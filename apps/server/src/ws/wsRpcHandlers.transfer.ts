import { Effect, Queue, Stream } from "effect";
import * as Option from "effect/Option";
import * as Path from "node:path";
import { lstat, realpath } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { WS_METHODS } from "@bigbud/contracts/constants/websocket.constant.ts";
import type {
  TransferEndpoint,
  TransferGrant,
  TransferSnapshot,
} from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { TransferStartInput } from "@bigbud/contracts/transfer/transfer.rpc.ts";
import { TransferManager } from "../transfer/TransferManager.ts";
import { makeResolvedTransferSpec } from "../transfer/transferResolvedSpec.ts";
import {
  makeTransferGrantAuthority,
  TransferGrantError,
  type TransferGrantExpectation,
} from "../transfer/transferGrantAuthority.ts";
import { resolveRegisteredWorkspacePath } from "../transfer/transferResolve.workspace.ts";
import { createTransferPublishedGrant } from "../transfer/transferPublishedGrant.ts";
import { resolvePublishedOutputLocation } from "../transfer/transferPublishedGrant.resolve.ts";
import {
  BrowserUploadSessionRegistry,
  cancelUnfinishedBrowserUpload,
} from "../transfer/TransferBrowserUploadRegistry.ts";
import { ServerConfig } from "../startup/config.ts";
import { RemoteAgentTransferProxy } from "../remote-agent/remoteAgentTransferProxy.ts";
import { selectTransferRpcRoute } from "./wsRpcHandlers.transfer.route.ts";
import type { WorkspaceRuntimeShape } from "../workspace-runtime/Services/WorkspaceRuntime.ts";
import type { ProjectionProjectRepositoryShape } from "../persistence/Services/ProjectionProjects.ts";

interface TransferResolverContext {
  readonly workspaceRuntime: WorkspaceRuntimeShape;
  readonly projectionProjectRepository: ProjectionProjectRepositoryShape | undefined;
}

interface LocalTransferPathResolver {
  readonly source: (path: string) => Promise<string>;
  readonly destination: (path: string) => Promise<string>;
}

const terminalTransferStates = new Set([
  "done",
  "doneWithWarnings",
  "failed",
  "cancelled",
  "expired",
]);
const canonicalSource = (path: string) => realpath(path);
const canonicalDestination = async (path: string) => {
  const requested = Path.resolve(path);
  const info = await lstat(requested);
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new TransferGrantError("Local destination must be an existing real directory.");
  }
  const canonical = await realpath(requested);
  if (canonical !== requested) {
    throw new TransferGrantError("Local destination path contains a symlink component.");
  }
  return canonical;
};

export const makeWsRpcTransferHandlers = (
  context: TransferResolverContext,
  localPathResolver: LocalTransferPathResolver = {
    source: canonicalSource,
    destination: canonicalDestination,
  },
) =>
  Effect.gen(function* () {
    const manager = yield* TransferManager;
    const config = yield* ServerConfig;
    const proxy = yield* Effect.serviceOption(RemoteAgentTransferProxy);
    const browserUploads = yield* BrowserUploadSessionRegistry;
    const grants = makeTransferGrantAuthority(
      config.mode === "desktop" ? config.transferGrantKey : undefined,
    );

    const resolveWorkspace = (
      endpoint: Extract<TransferEndpoint, { kind: "workspace" }>,
      purpose: "source" | "destination",
    ) => {
      if (!context.projectionProjectRepository) {
        return Effect.die(new TransferGrantError("Registered workspaces are unavailable."));
      }
      return resolveRegisteredWorkspacePath({
        endpoint,
        projects: context.projectionProjectRepository,
        runtime: context.workspaceRuntime,
        purpose,
      });
    };

    const resolveSource = (endpoint: TransferEndpoint) =>
      endpoint.kind === "local"
        ? Effect.tryPromise({
            try: () => localPathResolver.source(endpoint.path),
            catch: () => new TransferGrantError("Local transfer source is unavailable."),
          }).pipe(Effect.map((path) => ({ kind: "local" as const, path })))
        : resolveWorkspace(endpoint, "source");

    const resolveDestination = (endpoint: TransferEndpoint) =>
      endpoint.kind === "local"
        ? Effect.tryPromise({
            try: () => localPathResolver.destination(endpoint.path),
            catch: () => new TransferGrantError("Local destination parent is unavailable."),
          }).pipe(Effect.map((path) => ({ kind: "local" as const, path })))
        : resolveWorkspace(endpoint, "destination");

    const start = (input: TransferStartInput) =>
      Effect.orDie(
        Effect.gen(function* () {
          if (input.sources.length === 0) {
            return yield* Effect.die(new TransferGrantError("A transfer requires a source."));
          }
          const sourceKinds = new Set(input.sources.map((source) => source.kind));
          if (sourceKinds.size !== 1) {
            return yield* Effect.die(
              new TransferGrantError("Mixed source routes are unsupported."),
            );
          }
          const remoteEndpoint =
            input.sources[0]?.kind === "workspace" ? input.sources[0] : input.destination;
          if (remoteEndpoint.kind !== "workspace") {
            return yield* Effect.die(
              new TransferGrantError("A registered workspace endpoint is required."),
            );
          }
          if (
            (input.sources[0]?.kind === "workspace") ===
            (input.destination.kind === "workspace")
          ) {
            return yield* Effect.die(
              new TransferGrantError("Transfers require exactly one registered workspace side."),
            );
          }
          const targetId = remoteEndpoint.executionTargetId;
          const sourceGrants = input.sourceGrants;
          const localSources = input.sources.filter((source) => source.kind === "local");
          const grantChecks: Array<{ grant: TransferGrant; expected: TransferGrantExpectation }> =
            [];
          if (localSources.length > 0) {
            if (sourceGrants.length !== localSources.length) {
              return yield* Effect.die(
                new TransferGrantError("Every local source requires one grant."),
              );
            }
            for (const [index, endpoint] of localSources.entries()) {
              const grant = sourceGrants[index]!;
              if (endpoint.path !== grant.canonicalLocalPath) {
                return yield* Effect.die(
                  new TransferGrantError("Local source must match its granted canonical path."),
                );
              }
              grantChecks.push({
                grant,
                expected: {
                  operation: "upload",
                  direction: "upload",
                  canonicalLocalPath: grant.canonicalLocalPath,
                  targetId,
                },
              });
            }
          } else if (sourceGrants.length !== 0) {
            return yield* Effect.die(
              new TransferGrantError("Workspace sources must not carry local grants."),
            );
          }
          if (input.destination.kind === "local") {
            const grant = input.destinationGrant;
            if (!grant || input.destination.path !== grant.canonicalLocalPath) {
              return yield* Effect.die(
                new TransferGrantError(
                  "Local destination must match its granted canonical folder.",
                ),
              );
            }
            grantChecks.push({
              grant,
              expected: {
                operation: "download",
                direction: "download",
                canonicalLocalPath: grant.canonicalLocalPath,
                targetId,
              },
            });
          } else if (input.destinationGrant) {
            return yield* Effect.die(
              new TransferGrantError("Workspace destinations must not carry a local grant."),
            );
          }
          grants.verifyAndConsumeBatch(grantChecks);

          const resolvedSources = yield* Effect.all(input.sources.map(resolveSource));
          for (const [index, endpoint] of input.sources.entries()) {
            const resolved = resolvedSources[index];
            if (
              endpoint.kind === "local" &&
              (resolved?.kind !== "local" ||
                resolved.path !== sourceGrants[index]?.canonicalLocalPath)
            ) {
              return yield* Effect.die(
                new TransferGrantError("Local source changed after grant authorization."),
              );
            }
          }
          const resolvedDestination = yield* resolveDestination(input.destination);
          let destination;
          if (resolvedDestination.kind === "local") {
            if (
              input.destination.kind !== "local" ||
              resolvedDestination.path !== input.destinationGrant?.canonicalLocalPath
            ) {
              return yield* Effect.die(
                new TransferGrantError("Local destination changed after grant authorization."),
              );
            }
            destination = { kind: "local" as const, paths: [resolvedDestination.path] };
          } else {
            destination = {
              kind: "workspace" as const,
              executionTargetId: resolvedDestination.executionTargetId,
              workspaceRoot: resolvedDestination.workspaceRoot,
              relativePaths: [resolvedDestination.relativePath],
            };
          }

          const sources = resolvedSources.map((source) =>
            source.kind === "local"
              ? { kind: "local" as const, paths: [source.path] }
              : {
                  kind: "workspace" as const,
                  executionTargetId: source.executionTargetId,
                  workspaceRoot: source.workspaceRoot,
                  relativePaths: [source.relativePath],
                },
          );
          const route = yield* selectTransferRpcRoute(input, targetId, proxy);
          if (route.kind === "unsupported") {
            return yield* Effect.die(
              new TransferGrantError(
                input.placement !== "tree"
                  ? "Install or update the bigbud agent on this host to stage terminal uploads outside the workspace."
                  : "No supported transfer route is available for this workspace.",
              ),
            );
          }
          if (route.kind === "remoteToRemoteRefused" || route.kind === "local") {
            return yield* Effect.die(
              new TransferGrantError("Remote-to-remote transfers are not supported."),
            );
          }
          const spec = makeResolvedTransferSpec({
            transferId: randomBytes(16).toString("hex"),
            sources,
            destination,
            placement: input.placement,
            direction: input.sources[0]?.kind === "workspace" ? "download" : "upload",
            kind: route.kind,
          });
          if (route.kind === "agent" && Option.isNone(proxy)) {
            return yield* Effect.die(
              new TransferGrantError("Agent transfer proxy is unavailable."),
            );
          }
          const startEffect = manager.startResolved(spec);
          if (route.kind === "agent") {
            if (Option.isNone(proxy)) {
              return yield* Effect.die(
                new TransferGrantError("Agent transfer proxy is unavailable."),
              );
            }
            return (yield* startEffect.pipe(
              Effect.provideService(RemoteAgentTransferProxy, proxy.value),
            )).transferId;
          }
          return (yield* startEffect).transferId;
        }),
      );

    const cancelOne = (transferId: string) =>
      Effect.gen(function* () {
        const cancelledUpload = yield* Effect.tryPromise({
          try: () => cancelUnfinishedBrowserUpload(browserUploads.uploads, transferId),
          catch: () => new TransferGrantError("Could not cancel browser upload."),
        }).pipe(Effect.orDie);
        if (cancelledUpload) return;
        const cancel = manager.cancel(transferId);
        yield* Option.isSome(proxy)
          ? cancel.pipe(Effect.provideService(RemoteAgentTransferProxy, proxy.value), Effect.orDie)
          : Effect.orDie(cancel);
      });

    return {
      [WS_METHODS.transfersStart]: start,
      [WS_METHODS.transfersPause]: ({ transferId }: { transferId: string }) =>
        Effect.orDie(transferId === "all" ? manager.pauseAll() : manager.pause(transferId)),
      [WS_METHODS.transfersResume]: ({ transferId }: { transferId: string }) => {
        const resume = transferId === "all" ? manager.resumeAll() : manager.resume(transferId);
        return Effect.orDie(
          Option.isSome(proxy)
            ? resume.pipe(Effect.provideService(RemoteAgentTransferProxy, proxy.value))
            : resume,
        );
      },
      [WS_METHODS.transfersCancel]: ({ transferId }: { transferId: string }) =>
        Effect.orDie(
          transferId === "all"
            ? Effect.gen(function* () {
                const browserIds = new Set(browserUploads.uploads.keys());
                for (const id of browserIds) yield* cancelOne(id);
                for (const snapshot of yield* manager.list()) {
                  if (
                    !browserIds.has(snapshot.transferId) &&
                    !terminalTransferStates.has(snapshot.state)
                  ) {
                    yield* cancelOne(snapshot.transferId);
                  }
                }
              })
            : cancelOne(transferId),
        ),
      [WS_METHODS.transfersList]: () => Effect.orDie(manager.list()),
      [WS_METHODS.transfersGetPublishedGrant]: ({
        transferId,
        destinationPath,
      }: {
        transferId: string;
        destinationPath: string;
      }) =>
        Effect.gen(function* () {
          if (
            config.mode !== "desktop" ||
            !config.transferGrantKey ||
            !/^[0-9a-f]{64}$/.test(config.transferGrantKey)
          ) {
            return yield* Effect.die(
              new TransferGrantError("Native drag authorization is unavailable."),
            );
          }
          const publication = yield* Effect.orDie(manager.publication(transferId));
          if (!publication)
            return yield* Effect.die(new TransferGrantError("Transfer does not exist."));
          const location = yield* Effect.orDie(
            Effect.tryPromise({
              try: () => resolvePublishedOutputLocation({ ...publication, destinationPath }),
              catch: () =>
                new TransferGrantError("Published output is not eligible for drag authorization."),
            }),
          );
          return createTransferPublishedGrant({
            keyHex: config.transferGrantKey,
            transferId,
            ...location,
          });
        }),
      [WS_METHODS.transfersSubscribe]: () =>
        Stream.callback<TransferSnapshot>((queue) =>
          Effect.orDie(manager.subscribeAll((snapshot) => Queue.offerUnsafe(queue, snapshot))).pipe(
            Effect.tap((unsubscribe) =>
              Effect.addFinalizer(() => Effect.asVoid(Effect.sync(unsubscribe))),
            ),
          ),
        ).pipe(
          Stream.throttle({ cost: () => 1, units: 1, duration: "250 millis", strategy: "shape" }),
        ),
      [WS_METHODS.transfersRemoveTransferFiles]: ({
        targetId,
        grant,
      }: {
        targetId: string;
        grant: TransferGrant;
      }) =>
        Effect.orDie(
          Effect.gen(function* () {
            grants.verifyAndConsume(grant, {
              operation: "removeHostFiles",
              direction: "none",
              canonicalLocalPath: "",
              targetId,
            });
            if (Option.isNone(proxy)) {
              return yield* Effect.die(new TransferGrantError("Transfer cleanup is unavailable."));
            }
            yield* manager
              .removeHostFiles(targetId)
              .pipe(Effect.provideService(RemoteAgentTransferProxy, proxy.value));
          }),
        ),
    };
  });

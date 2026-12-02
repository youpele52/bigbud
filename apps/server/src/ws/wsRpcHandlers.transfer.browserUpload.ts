import { Effect, Option } from "effect";
import { link, lstat, stat } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { WS_METHODS } from "@bigbud/contracts/constants/websocket.constant.ts";
import type {
  BrowserUploadBeginInput,
  TransferUploadPartInput,
  TransferUploadPartResult,
} from "@bigbud/contracts/transfer/transfer.rpc.ts";
import {
  BrowserUploadError,
  appendBrowserUpload,
  beginBrowserUpload,
  cancelBrowserUpload,
  takeFinalizedBrowserUpload,
  type BrowserUploadSession,
} from "../transfer/browserUpload.ts";
import { RemoteAgentTransferProxy } from "../remote-agent/remoteAgentTransferProxy.ts";
import { TransferManager } from "../transfer/TransferManager.ts";
import { makeResolvedTransferSpec } from "../transfer/transferResolvedSpec.ts";
import {
  BrowserUploadSessionRegistry,
  cancelUnfinishedBrowserUpload,
  type BrowserUploadRuntime,
} from "../transfer/TransferBrowserUploadRegistry.ts";
import { resolveRegisteredWorkspacePath } from "../transfer/transferResolve.workspace.ts";
import type { ProjectionProjectRepositoryShape } from "../persistence/Services/ProjectionProjects.ts";
import type { WorkspaceRuntimeShape } from "../workspace-runtime/Services/WorkspaceRuntime.ts";
import { ServerConfig } from "../startup/config.ts";
import { TransferGrantError } from "../transfer/transferGrantAuthority.ts";

export interface BrowserUploadContext {
  readonly workspaceRuntime: WorkspaceRuntimeShape;
  readonly projectionProjectRepository: ProjectionProjectRepositoryShape | undefined;
}

export interface BrowserUploadHandlerOptions {
  /** Enable only when an enclosing authenticated HTTP router owns admission. */
  readonly allowAuthenticatedRemoteRoute?: boolean;
}
const terminal = new Set(["done", "doneWithWarnings", "failed", "cancelled", "expired"]);

export const makeWsRpcBrowserUploadHandlers = (
  context: BrowserUploadContext,
  options: BrowserUploadHandlerOptions = {},
) =>
  Effect.gen(function* () {
    const manager = yield* TransferManager;
    const config = yield* ServerConfig;
    const proxy = yield* Effect.serviceOption(RemoteAgentTransferProxy);
    const browserRegistry = yield* BrowserUploadSessionRegistry;
    const active = browserRegistry.uploads;
    const allowedMode =
      config.mode === "desktop" ||
      config.mode === "web" ||
      (options.allowAuthenticatedRemoteRoute === true && config.mode === "remote");
    const stagingReady = allowedMode && browserRegistry.available;

    const cleanup = (upload: BrowserUploadRuntime) => {
      active.delete(upload.transferId);
      void cancelBrowserUpload(upload.session).catch(() => undefined);
    };
    const stopTerminalWatch = yield* Effect.orDie(
      manager.subscribeAll((snapshot) => {
        if (!terminal.has(snapshot.state)) return;
        const upload = active.get(snapshot.transferId);
        if (upload?.state === "running" || upload?.state === "starting") cleanup(upload);
      }),
    );
    yield* Effect.addFinalizer(() => Effect.sync(stopTerminalWatch));

    const resolveDestination = (input: BrowserUploadBeginInput) => {
      if (!context.projectionProjectRepository) {
        return Effect.die(new TransferGrantError("Registered workspaces are unavailable."));
      }
      return resolveRegisteredWorkspacePath({
        endpoint: {
          kind: "workspace",
          executionTargetId: input.destination.executionTargetId,
          workspaceRoot: input.destination.workspaceRoot,
          relativePath: input.destination.relativePath,
        },
        projects: context.projectionProjectRepository,
        runtime: context.workspaceRuntime,
        purpose: "destination",
      });
    };

    const specFor = (
      transferId: string,
      sourcePath: string,
      destination: { executionTargetId: string; workspaceRoot: string; relativePath: string },
      placement: "tree" | "terminalStaging",
    ) =>
      makeResolvedTransferSpec({
        transferId,
        sources: [{ kind: "local", paths: [sourcePath] }],
        destination: {
          kind: "workspace",
          executionTargetId: destination.executionTargetId,
          workspaceRoot: destination.workspaceRoot,
          relativePaths: [destination.relativePath],
        },
        direction: "upload",
        placement,
        kind: "browserUpload",
        literalOnly: true,
      });

    const ensureNamedSource = (session: BrowserUploadSession, filename: string) =>
      Effect.tryPromise({
        try: async () => {
          const source = join(session.sessionDir, "source");
          const named = join(session.sessionDir, filename);
          if (source !== named) {
            try {
              await link(source, named);
            } catch (cause) {
              if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
              const [sourceInfo, namedInfo] = await Promise.all([stat(source), lstat(named)]);
              if (
                !namedInfo.isFile() ||
                namedInfo.isSymbolicLink() ||
                sourceInfo.dev !== namedInfo.dev ||
                sourceInfo.ino !== namedInfo.ino
              )
                throw new TransferGrantError("Browser upload filename is not owned.");
            }
          }
          return named;
        },
        catch: () => new TransferGrantError("Could not stage browser upload filename."),
      });

    const startReady = (upload: BrowserUploadRuntime) =>
      Effect.orDie(
        Effect.gen(function* () {
          if (["starting", "running"].includes(upload.state)) return upload.transferId;
          if (Option.isNone(proxy)) {
            return yield* Effect.die(new TransferGrantError("Transfer execution is unavailable."));
          }
          upload.state = "starting";
          let finish!: () => void;
          upload.startingPromise = new Promise((resolve) => {
            finish = resolve;
          });
          try {
            const started = yield* Effect.result(
              manager
                .startResolved(upload.spec)
                .pipe(Effect.provideService(RemoteAgentTransferProxy, proxy.value)),
            );
            if (started._tag === "Failure") {
              upload.state = "ready";
              return yield* Effect.die(started.failure);
            }
            const claim = yield* Effect.tryPromise({
              try: () => takeFinalizedBrowserUpload(upload.session),
              catch: (cause) =>
                cause instanceof BrowserUploadError
                  ? cause
                  : new TransferGrantError("Finalized browser upload source claim failed."),
            }).pipe(Effect.result);
            if (claim._tag === "Failure") {
              yield* manager.cancel(upload.transferId).pipe(
                Effect.provideService(RemoteAgentTransferProxy, proxy.value),
                Effect.catchCause(() => Effect.void),
              );
              cleanup(upload);
              return yield* Effect.die(claim.failure);
            }
            const [claimedInfo, sourceInfo] = yield* Effect.tryPromise({
              try: () => Promise.all([stat(claim.success), stat(upload.sourcePath)]),
              catch: () =>
                new TransferGrantError("Finalized browser upload source is unavailable."),
            }).pipe(Effect.orDie);
            if (claimedInfo.dev !== sourceInfo.dev || claimedInfo.ino !== sourceInfo.ino) {
              yield* manager.cancel(upload.transferId).pipe(
                Effect.provideService(RemoteAgentTransferProxy, proxy.value),
                Effect.catchCause(() => Effect.void),
              );
              cleanup(upload);
              return yield* Effect.die(
                new TransferGrantError("Finalized browser upload source changed."),
              );
            }
            upload.state = "running";
            return upload.transferId;
          } finally {
            finish();
            upload.startingPromise = undefined;
          }
        }),
      );

    const begin = (input: BrowserUploadBeginInput) =>
      Effect.orDie(
        Effect.gen(function* () {
          if (!stagingReady || !browserRegistry.available) {
            return yield* Effect.die(new TransferGrantError("Browser uploads are disabled."));
          }
          const releaseAdmission = yield* Effect.try({
            try: () => browserRegistry.reserveBegin(input.size),
            catch: () => new TransferGrantError("Browser upload staging is at capacity."),
          });
          let reservedSession: BrowserUploadSession | undefined;
          const runBegin = Effect.gen(function* () {
            if (Option.isNone(proxy)) {
              return yield* Effect.die(
                new TransferGrantError("Transfer execution is unavailable."),
              );
            }
            const destination = yield* resolveDestination(input);
            const transferId = randomBytes(16).toString("hex");
            reservedSession = yield* Effect.tryPromise({
              try: () =>
                beginBrowserUpload(config.stateDir, {
                  transferId,
                  owner: randomBytes(32).toString("hex"),
                  filename: input.filename,
                  size: input.size,
                }),
              catch: (cause) =>
                cause instanceof BrowserUploadError
                  ? cause
                  : new TransferGrantError("Could not start browser upload."),
            });
            const session = reservedSession;
            const sourcePath = yield* ensureNamedSource(session, input.filename);
            const upload: BrowserUploadRuntime = {
              session,
              transferId,
              filename: input.filename,
              size: input.size,
              spec: specFor(transferId, sourcePath, destination, input.placement),
              sourcePath,
              destinationRoot: destination.workspaceRoot,
              state: input.size === 0 ? "ready" : "receiving",
              receivedBytes: 0,
            };
            active.set(transferId, upload);
            reservedSession = undefined;
            if (input.size === 0) yield* startReady(upload);
            return transferId;
          });
          return yield* runBegin.pipe(
            Effect.ensuring(
              Effect.gen(function* () {
                if (reservedSession) {
                  yield* Effect.tryPromise({
                    try: () => cancelBrowserUpload(reservedSession!),
                    catch: () => undefined,
                  }).pipe(Effect.ignore);
                }
                releaseAdmission();
              }),
            ),
          );
        }),
      );

    const part = (input: TransferUploadPartInput): Effect.Effect<TransferUploadPartResult> =>
      Effect.orDie(
        Effect.gen(function* () {
          const upload = active.get(input.transferId);
          if (!upload)
            return yield* Effect.die(new TransferGrantError("Browser upload is unknown."));
          if ("abort" in input) {
            const cancelled = yield* Effect.tryPromise({
              try: () => cancelUnfinishedBrowserUpload(active, input.transferId),
              catch: () => new TransferGrantError("Could not cancel browser upload."),
            }).pipe(Effect.orDie);
            if (!cancelled) {
              if (Option.isNone(proxy)) {
                return yield* Effect.die(
                  new TransferGrantError("Transfer execution is unavailable."),
                );
              }
              yield* manager
                .cancel(input.transferId)
                .pipe(Effect.provideService(RemoteAgentTransferProxy, proxy.value), Effect.orDie);
            }
            return {
              transferId: input.transferId,
              nextOffset: upload.receivedBytes,
              complete: upload.state === "running",
              aborted: true,
            };
          }
          if (upload.state === "starting" && upload.startingPromise) {
            const started = upload.startingPromise;
            yield* Effect.promise(() => started);
            if (active.get(input.transferId)?.state === "running") {
              return {
                transferId: input.transferId,
                nextOffset: upload.receivedBytes,
                complete: true,
                aborted: false,
              };
            }
          }
          const appended = yield* Effect.tryPromise({
            try: () => appendBrowserUpload(upload.session, input),
            catch: (cause) =>
              cause instanceof BrowserUploadError
                ? cause
                : new TransferGrantError("Browser upload chunk failed."),
          }).pipe(Effect.result);
          if (appended._tag === "Failure") {
            if (
              appended.failure instanceof BrowserUploadError &&
              appended.failure.code === "HashMismatch"
            )
              cleanup(upload);
            return yield* Effect.die(appended.failure);
          }
          upload.receivedBytes = appended.success.nextOffset;
          if (appended.success.complete && upload.state !== "running") {
            upload.state = "ready";
            yield* startReady(upload);
          }
          return {
            transferId: input.transferId,
            nextOffset: appended.success.nextOffset,
            complete: appended.success.complete,
            aborted: false,
          };
        }),
      );

    return {
      [WS_METHODS.transfersBeginBrowserUpload]: begin,
      [WS_METHODS.transfersUploadPart]: part,
    };
  });

/**
 * Reusable begin/part API for a separately authenticated HTTP route.
 * Only pass `allowAuthenticatedRemoteRoute` from inside the remote-client or mobile auth layer.
 */
export const makeBrowserUploadTransferApi = (
  context: BrowserUploadContext,
  options: BrowserUploadHandlerOptions = {},
) => makeWsRpcBrowserUploadHandlers(context, options);

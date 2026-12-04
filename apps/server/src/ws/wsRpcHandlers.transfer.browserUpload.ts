import { Effect, Option } from "effect";
import { stat } from "node:fs/promises";
import { browserUploadBeginHandler } from "./wsRpcHandlers.transfer.browserUpload.begin.ts";
import { authorizeBrowserUploadPart } from "../transfer/browserUpload.manifest.ts";
import { WS_METHODS } from "@bigbud/contracts/constants/websocket.constant.ts";
import type {
  BrowserUploadBeginInput,
  TransferUploadPartInput,
  TransferUploadPartResult,
} from "@bigbud/contracts/transfer/transfer.rpc.ts";
import {
  BrowserUploadError,
  appendBrowserUpload,
  cancelBrowserUpload,
  takeFinalizedBrowserUpload,
} from "../transfer/browserUpload.ts";
import { RemoteAgentTransferProxy } from "../remote-agent/remoteAgentTransferProxy.ts";
import { TransferManager } from "../transfer/TransferManager.ts";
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

    const begin = browserUploadBeginHandler({
      stateDir: config.stateDir,
      route: `${config.mode}:${options.allowAuthenticatedRemoteRoute ? "http" : "ws"}`,
      registry: browserRegistry,
      available: stagingReady && Option.isSome(proxy),
      manager,
      resolve: resolveDestination,
      start: startReady,
    });

    const part = (input: TransferUploadPartInput): Effect.Effect<TransferUploadPartResult> =>
      Effect.orDie(
        Effect.gen(function* () {
          const upload = active.get(input.transferId);
          if (!upload)
            return yield* Effect.die(new TransferGrantError("Browser upload is unknown."));
          authorizeBrowserUploadPart(upload.binding, input.resumeKey);
          if (
            upload.expiresAt !== undefined &&
            upload.state === "receiving" &&
            Date.now() >= upload.expiresAt
          )
            return yield* Effect.die(new TransferGrantError("Browser upload expired."));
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

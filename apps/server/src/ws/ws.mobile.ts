import {
  type ClientOrchestrationCommand,
  ORCHESTRATION_WS_METHODS,
  OrchestrationDispatchCommandError,
  OrchestrationGetFullThreadDiffError,
  OrchestrationGetMobileThreadError,
  OrchestrationGetSnapshotError,
  OrchestrationGetTurnDiffError,
  OrchestrationReplayEventsError,
  type ThreadId,
  WS_METHODS,
} from "@bigbud/contracts";
import {
  MOBILE_RECOVERY_WS_METHODS,
  MobileRecoveryBaselineError,
  type MobileRecoveryBaselineInput,
  type MobileRecoverySubscriptionInput,
} from "@bigbud/contracts/server/mobile.recovery";
import { MobileWsRpcGroup } from "@bigbud/contracts/server/rpc.mobile";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { readBoundedMobileSnapshot, readBoundedMobileThread } from "./ws.mobile.bounded.ts";
import { rejectWithoutMobileGatewayCredential } from "../mobile/mobileGatewayCredential";
import { MobileRemoteControl } from "../mobile/Services/MobileRemoteControl";
import { observeRpcEffect, observeRpcStreamEffect } from "../observability/RpcInstrumentation";
import {
  makeOrderedOrchestrationDomainEventStream,
  makeServerConfigUpdateStream,
  makeThinkingActivityDeltaStream,
} from "./wsStreams";
import { makeMobileRecoveryFrameStream } from "./wsMobileRecovery.ts";
import { makeWsRpcContext } from "./wsRpcContext";
import type { BootstrapCommandLock } from "./wsBootstrap.lock.ts";
import {
  makeMobileRecoveryOutcomeHandler,
  validateMobileRequestSession,
} from "./ws.mobile.recovery.ts";
import { serveUntilMobileSessionEnds } from "./ws.mobile.sessionEnd.ts";
import { makeWsRpcMomentsHandlers } from "./wsRpcHandlers.moments.ts";

const ALLOWED_MOBILE_COMMAND_TYPES = new Set([
  "thread.turn.start",
  "thread.message.submit",
  "thread.turn.interrupt",
  "thread.approval.respond",
  "thread.user-input.respond",
  "thread.archive",
  "thread.provider-modes.set",
]);

const MOBILE_RECOVERY_BASELINE_UNIMPLEMENTED_MESSAGE =
  't3/orchestration/Services/ProjectionSnapshotQuery: Unimplemented method "getMobileRecoveryBaseline"';

const isMissingMobileRecoveryBaseline = (cause: unknown): boolean =>
  cause instanceof Error &&
  cause.name === "UnimplementedError" &&
  cause.message === MOBILE_RECOVERY_BASELINE_UNIMPLEMENTED_MESSAGE;

const makeMobileWsRpcLayer = (
  withBootstrapCommandLock: BootstrapCommandLock,
  request: HttpServerRequest.HttpServerRequest,
) =>
  MobileWsRpcGroup.toLayer(
    Effect.gen(function* () {
      const context = yield* makeWsRpcContext(withBootstrapCommandLock);
      const momentsHandlers = yield* makeWsRpcMomentsHandlers;

      return MobileWsRpcGroup.of({
        ...makeMobileRecoveryOutcomeHandler(context),
        ...momentsHandlers,
        [MOBILE_RECOVERY_WS_METHODS.getBaseline]: (input: MobileRecoveryBaselineInput) =>
          observeRpcEffect(
            MOBILE_RECOVERY_WS_METHODS.getBaseline,
            Effect.gen(function* () {
              const selectedThreadId = input.selectedThreadId ?? null;
              const getMobileRecoveryBaseline =
                context.projectionSnapshotQuery.getMobileRecoveryBaseline;
              if (getMobileRecoveryBaseline === undefined) {
                return yield* new MobileRecoveryBaselineError({
                  message: "Mobile recovery baseline is unavailable on this server",
                });
              }
              const baseline = yield* getMobileRecoveryBaseline(selectedThreadId).pipe(
                Effect.catchDefect((cause) =>
                  isMissingMobileRecoveryBaseline(cause)
                    ? Effect.fail(
                        new MobileRecoveryBaselineError({
                          message: "Mobile recovery baseline is unavailable on this server",
                        }),
                      )
                    : Effect.die(cause),
                ),
              );
              return {
                version: 1 as const,
                recoveryAttemptId: input.recoveryAttemptId,
                serverEpoch: context.orchestrationEngine.serverEpoch ?? "unavailable",
                snapshotSequence: baseline.snapshotSequence,
                snapshot: baseline.snapshot,
                selectedThread: baseline.selectedThread,
              };
            }).pipe(
              Effect.mapError((cause) => {
                if (Schema.is(MobileRecoveryBaselineError)(cause)) return cause;
                // A persistence failure may carry a user-facing baseline error
                // (e.g. "too large for mobile"); pass that message to the phone.
                const inner = (cause as { readonly cause?: unknown }).cause;
                return Schema.is(MobileRecoveryBaselineError)(inner)
                  ? inner
                  : new MobileRecoveryBaselineError({
                      message: "Failed to load mobile recovery baseline",
                      cause,
                    });
              }),
            ),
            { "rpc.aggregate": "mobile-orchestration" },
          ),
        [MOBILE_RECOVERY_WS_METHODS.subscribe]: (input: MobileRecoverySubscriptionInput) =>
          observeRpcStreamEffect(
            MOBILE_RECOVERY_WS_METHODS.subscribe,
            makeMobileRecoveryFrameStream({
              recoveryAttemptId: input.recoveryAttemptId,
              baselineSequence: input.baselineSequence,
              clientServerEpoch: input.serverEpoch,
              orchestrationEngine: context.orchestrationEngine,
              serverEpoch: context.orchestrationEngine.serverEpoch ?? "unavailable",
            }),
            { "rpc.aggregate": "mobile-orchestration" },
          ),
        // Legacy mobile clients only: the bounded mobile baseline, never the full snapshot.
        [ORCHESTRATION_WS_METHODS.getSnapshot]: (_input: unknown) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.getSnapshot,
            readBoundedMobileSnapshot(context).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationGetSnapshotError({
                    message: "Failed to load orchestration snapshot",
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "mobile-orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.getMobileThread]: (input: { threadId: ThreadId }) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.getMobileThread,
            readBoundedMobileThread(context, input.threadId).pipe(
              Effect.mapError((cause) =>
                Schema.is(OrchestrationGetMobileThreadError)(cause)
                  ? cause
                  : new OrchestrationGetMobileThreadError({
                      message: "Failed to load mobile thread",
                      cause,
                    }),
              ),
            ),
            { "rpc.aggregate": "mobile-orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.dispatchCommand]: (command: unknown) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.dispatchCommand,
            Effect.gen(function* () {
              // A revoked or expired session dispatches nothing, even in the
              // moment before its socket close lands.
              const session = yield* validateMobileRequestSession(context, request);
              if (session === null) {
                return yield* new OrchestrationDispatchCommandError({
                  message: "Mobile session is no longer authorized",
                  code: "unauthorized",
                });
              }
              // RPC decoding already validated this command. Authorize before
              // normalization, which can hydrate host paths and persist uploads.
              const clientCommand = command as ClientOrchestrationCommand;
              if (!ALLOWED_MOBILE_COMMAND_TYPES.has(clientCommand.type)) {
                return yield* new OrchestrationDispatchCommandError({
                  message: `Command ${clientCommand.type} is not available on mobile.`,
                  code: "unauthorized",
                });
              }
              if (
                session.scope !== "thread-control" &&
                !(
                  session.scope === "approve-only" &&
                  clientCommand.type === "thread.approval.respond"
                )
              ) {
                return yield* new OrchestrationDispatchCommandError({
                  message: `Command ${clientCommand.type} is not permitted by this mobile session scope.`,
                  code: "unauthorized",
                });
              }
              const normalizedCommand = yield* context.normalizeDispatchCommand(clientCommand);
              return yield* context.dispatchNormalizedCommand(normalizedCommand, "mobile");
            }).pipe(
              Effect.mapError((cause) =>
                Schema.is(OrchestrationDispatchCommandError)(cause)
                  ? cause
                  : new OrchestrationDispatchCommandError({
                      message: "Failed to dispatch orchestration command",
                      cause,
                    }),
              ),
            ),
            { "rpc.aggregate": "mobile-orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.getTurnDiff]: (input: any) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.getTurnDiff,
            context.checkpointDiffQuery.getTurnDiff(input).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationGetTurnDiffError({
                    message: "Failed to load turn diff",
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "mobile-orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.getFullThreadDiff]: (input: any) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.getFullThreadDiff,
            context.checkpointDiffQuery.getFullThreadDiff(input).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationGetFullThreadDiffError({
                    message: "Failed to load full thread diff",
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "mobile-orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.replayEvents]: (input: {
          readonly fromSequenceExclusive: number;
        }) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.replayEvents,
            context.orchestrationEngine.readReplay(input.fromSequenceExclusive).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationReplayEventsError({
                    message: "Failed to replay orchestration events",
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "mobile-orchestration" },
          ),
        [WS_METHODS.subscribeOrchestrationDomainEvents]: (input: {
          readonly consumerId?: string | undefined;
          readonly appliedSequence?: number | undefined;
        }) =>
          observeRpcStreamEffect(
            WS_METHODS.subscribeOrchestrationDomainEvents,
            makeOrderedOrchestrationDomainEventStream({
              orchestrationEngine: context.orchestrationEngine,
            }).pipe(
              Effect.map((events) => {
                const consumerId = input.consumerId ?? crypto.randomUUID();
                return events.pipe(
                  Stream.map((event) => ({
                    type: "batch" as const,
                    route: "direct-unmanaged" as const,
                    consumerId,
                    consumerGeneration: 0,
                    serverEpoch: context.orchestrationEngine.serverEpoch ?? "unavailable",
                    subscriptionGeneration: 0,
                    batchId: `mobile-${event.eventId}`,
                    events: [event],
                  })),
                );
              }),
            ),
            { "rpc.aggregate": "mobile-orchestration" },
          ),
        [WS_METHODS.subscribeThinkingActivityDeltas]: (_input: unknown) =>
          observeRpcStreamEffect(
            WS_METHODS.subscribeThinkingActivityDeltas,
            makeThinkingActivityDeltaStream({
              providerService: context.providerService,
              serverSettings: context.serverSettings,
            }),
            { "rpc.aggregate": "mobile-orchestration" },
          ),
        [WS_METHODS.subscribeServerConfig]: (_input: unknown) =>
          observeRpcStreamEffect(
            WS_METHODS.subscribeServerConfig,
            makeServerConfigUpdateStream({
              loadServerConfig: context.loadServerConfig,
              keybindings: context.keybindings,
              fullAuthority: false,
              providerRegistry: context.providerRegistry,
              discoveryRegistry: context.discoveryRegistry,
              serverSettings: context.serverSettings,
            }),
            { "rpc.aggregate": "mobile-server" },
          ),
        [WS_METHODS.gitRefreshStatus]: (input: Parameters<typeof context.gitManager.status>[0]) =>
          observeRpcEffect(WS_METHODS.gitRefreshStatus, context.gitManager.status(input), {
            "rpc.aggregate": "mobile-git",
          }),
      });
    }),
  ).pipe(Layer.provide(Layer.succeed(HttpServerRequest.HttpServerRequest, request)));

export const makeMobileWebsocketRpcRouteLayer = (withBootstrapCommandLock: BootstrapCommandLock) =>
  Layer.unwrap(
    Effect.succeed(
      HttpRouter.add(
        "GET",
        "/mobile-ws",
        Effect.gen(function* () {
          const gatewayRejection = yield* rejectWithoutMobileGatewayCredential;
          if (Option.isSome(gatewayRejection)) {
            return gatewayRejection.value;
          }
          const request = yield* HttpServerRequest.HttpServerRequest;
          const url = HttpServerRequest.toURL(request);
          if (Option.isNone(url)) {
            return HttpServerResponse.text("Invalid WebSocket URL", { status: 400 });
          }
          const token = url.value.searchParams.get("token");
          if (!token) {
            return HttpServerResponse.text("Unauthorized WebSocket connection", { status: 401 });
          }
          const mobileRemoteControl = yield* MobileRemoteControl;
          const session = yield* mobileRemoteControl.validateSessionToken(token);
          if (session === null) {
            return HttpServerResponse.text("Unauthorized WebSocket connection", { status: 401 });
          }
          const mobileWsRpcRuntimeLayer = makeMobileWsRpcLayer(
            withBootstrapCommandLock,
            request,
          ).pipe(Layer.provideMerge(RpcSerialization.layerJson));
          const rpcWebSocketHttpEffect = yield* RpcServer.toHttpEffectWebsocket(MobileWsRpcGroup, {
            spanPrefix: "mobile.ws.rpc",
            spanAttributes: {
              "rpc.transport": "websocket",
              "rpc.system": "effect-rpc",
            },
          }).pipe(Effect.provide(mobileWsRpcRuntimeLayer));
          return yield* serveUntilMobileSessionEnds(
            rpcWebSocketHttpEffect,
            request,
            mobileRemoteControl,
            session,
          );
        }),
      ),
    ),
  );

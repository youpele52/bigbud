import { createLegacyMobilePairing } from "../remote-backend/mobileOwnerPairing.legacy.ts";
import { Effect, Option, Schema, Stream } from "effect";
import {
  ServerCliProxyActivationError,
  ServerExportThreadContextError,
  ServerReadDocumentUrlError,
  ServerWriteHandoffDocumentError,
} from "@bigbud/contracts/server/server.ts";
import { ServerMobileRemoteError } from "@bigbud/contracts/server/mobile.ts";
import { FAVORITE_THREAD_LIMIT } from "@bigbud/contracts/constants/settings.constant.ts";
import { WS_METHODS } from "@bigbud/contracts/constants/websocket.constant.ts";
import { OrchestrationDispatchCommandError } from "@bigbud/contracts/orchestration/orchestration.rpc.ts";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";

import { cliProxyDiagnostic } from "../provider/Layers/CliProxy/Diagnostic.ts";
import { readPromptTextFromUrl } from "../attachments/documentUrl";
import { DocumentUrlError } from "../attachments/documentUrl.policy";
import { exportThreadContext } from "../orchestration/ThreadContextExport";
import { observeRpcEffect, observeRpcStreamEffect } from "../observability/RpcInstrumentation";
import { TRACE_RETAIN_ATTRIBUTE } from "../observability/TracePolicy.ts";
import type { WsRpcContext } from "./wsRpcContext";
import { writeHandoffDocumentFile } from "./wsHandoffDocument";
import { PingTraceSampler } from "./wsPingTraceSampler.ts";
import { makeServerConfigUpdateStream } from "./wsStreams";
import { resolveTextGenByProbeStatus } from "./wsSettingsResolver";
import type { ServerOpencodeV2ThreadToolsSetupInput } from "@bigbud/contracts/server/server.opencodeV2ThreadToolsSetup";
import { getOrchestrationThread } from "../orchestration/Services/OrchestrationEngine.ts";

/** Identifies the WebSocket connection an RPC arrived on. */
interface RpcCallOptions {
  readonly clientId: number;
}

export function makeServerWsRpcHandlers(context: WsRpcContext) {
  const pingTraceSampler = new PingTraceSampler();
  return {
    [WS_METHODS.serverGetOpencodeV2ThreadToolsSetup]: (
      input: ServerOpencodeV2ThreadToolsSetupInput,
    ) =>
      observeRpcEffect(
        WS_METHODS.serverGetOpencodeV2ThreadToolsSetup,
        context.v2ThreadToolsSetup.get(input),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverPing]: (_input: unknown, options?: RpcCallOptions) => {
      const connection = options?.clientId ?? "unknown";
      // The span only times the instant handler, so a duration rule would drop every
      // ping. A fixed sample per connection keeps ping cadence next to subscription
      // lifetimes; failed pings are kept by the trace policy's error rule.
      const retain = pingTraceSampler.shouldRetain(connection, Date.now());
      return observeRpcEffect(
        WS_METHODS.serverPing,
        Effect.sync(() => ({ serverTime: new Date().toISOString() })),
        {
          "rpc.aggregate": "server",
          "ws.client_id": connection,
          ...(retain ? { [TRACE_RETAIN_ATTRIBUTE]: true } : {}),
        },
      );
    },
    [WS_METHODS.serverGetConfig]: (_input: unknown) =>
      observeRpcEffect(WS_METHODS.serverGetConfig, context.loadServerConfig, {
        "rpc.aggregate": "server",
      }),
    [WS_METHODS.serverRefreshProviders]: (_input: unknown) =>
      observeRpcEffect(
        WS_METHODS.serverRefreshProviders,
        context.providerRegistry.refresh().pipe(Effect.map((providers) => ({ providers }))),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverRefreshUsageLimits]: (_input: unknown) =>
      observeRpcEffect(
        WS_METHODS.serverRefreshUsageLimits,
        context.providerRegistry.refreshUsageLimits,
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverActivateCliProxy]: (_input: unknown) =>
      observeRpcEffect(
        WS_METHODS.serverActivateCliProxy,
        context.activateCliProxy().pipe(
          Effect.catch(() =>
            context.providerRegistry.getProviders.pipe(
              Effect.orElseSucceed(() => []),
              Effect.map((providers) => ({
                providers,
                diagnostic: cliProxyDiagnostic("activation-unavailable"),
              })),
            ),
          ),
          Effect.flatMap(({ providers, diagnostic }) =>
            diagnostic === undefined
              ? Effect.succeed({ providers })
              : Effect.fail(new ServerCliProxyActivationError({ diagnostic, providers })),
          ),
        ),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverGetSettings]: (_input: unknown) =>
      observeRpcEffect(
        WS_METHODS.serverGetSettings,
        Effect.gen(function* () {
          const providers = yield* context.providerRegistry.getProviders;
          const rawSettings = yield* context.serverSettings.getSettings;
          return resolveTextGenByProbeStatus(rawSettings, providers);
        }),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverUpdateSettings]: (input: {
      readonly patch: Parameters<WsRpcContext["serverSettings"]["updateSettings"]>[0];
    }) =>
      observeRpcEffect(
        WS_METHODS.serverUpdateSettings,
        context.serverSettings.updateSettings(input.patch),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverSetThreadPinned]: (input: {
      readonly threadId: ThreadId;
      readonly pinned: boolean;
    }) =>
      observeRpcEffect(
        WS_METHODS.serverSetThreadPinned,
        Effect.gen(function* () {
          yield* context.dispatchNormalizedCommand({
            type: input.pinned ? "thread.pin" : "thread.unpin",
            commandId: context.serverCommandId(input.pinned ? "thread-pin" : "thread-unpin"),
            threadId: input.threadId,
          });
          const thread = yield* getOrchestrationThread(context.orchestrationEngine, input.threadId);
          // Pinned threads are operational: loaded at startup and never evicted.
          const readModel = yield* context.orchestrationEngine.getReadModel();
          const count = readModel.threads.filter(
            (candidate) => candidate.deletedAt === null && (candidate.pinnedAt ?? null) !== null,
          ).length;
          return {
            threadId: input.threadId,
            pinned: input.pinned,
            pinnedAt: thread?.pinnedAt ?? null,
            count,
            limit: FAVORITE_THREAD_LIMIT,
            remaining: FAVORITE_THREAD_LIMIT - count,
          };
        }).pipe(
          Effect.mapError((cause) =>
            Schema.is(OrchestrationDispatchCommandError)(cause)
              ? cause
              : new OrchestrationDispatchCommandError({
                  message: "Failed to update pinned thread",
                  cause,
                }),
          ),
        ),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverReadDocumentUrl]: (input: { readonly url: string }) =>
      observeRpcEffect(
        WS_METHODS.serverReadDocumentUrl,
        Effect.tryPromise({
          try: (signal) => readPromptTextFromUrl({ url: input.url, signal }),
          catch: (cause) =>
            new ServerReadDocumentUrlError({
              message:
                cause instanceof DocumentUrlError
                  ? cause.message
                  : "Could not extract this document. Try a different format or attach it locally.",
            }),
        }),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverWriteHandoffDocument]: (input: {
      readonly title?: string | undefined;
      readonly content: string;
    }) =>
      observeRpcEffect(
        WS_METHODS.serverWriteHandoffDocument,
        Effect.tryPromise({
          try: async () => ({ path: await writeHandoffDocumentFile(input) }),
          catch: (cause) =>
            new ServerWriteHandoffDocumentError({
              message: "Failed to write handoff document",
              cause,
            }),
        }),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverExportThreadContext]: (input: { readonly threadId: ThreadId }) =>
      observeRpcEffect(
        WS_METHODS.serverExportThreadContext,
        Effect.gen(function* () {
          const snapshot = yield* (
            Option.isSome(context.projectionOperationalStateQuery)
              ? context.projectionOperationalStateQuery.value
                  .getFullThreadHistory(input.threadId)
                  .pipe(
                    Effect.flatMap(
                      Option.match({
                        onNone: () => Effect.fail(new Error("Thread was not found.")),
                        onSome: Effect.succeed,
                      }),
                    ),
                  )
              : // Bounded reads only: without the history query there is no export.
                Effect.fail(new Error("Thread history is unavailable on this server."))
          ).pipe(
            Effect.mapError(
              (cause) =>
                new ServerExportThreadContextError({
                  message: "Failed to read thread snapshot",
                  cause,
                }),
            ),
          );
          return yield* Effect.tryPromise({
            try: async () =>
              exportThreadContext({
                threadId: input.threadId,
                snapshot,
                stateDir: context.config.stateDir,
              }),
            catch: (cause) =>
              new ServerExportThreadContextError({
                message: cause instanceof Error ? cause.message : "Failed to export thread context",
                cause,
              }),
          });
        }),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverRetryTextGeneration]: (
      input: import("@bigbud/contracts/server/rpc.textGeneration.ts").RetryThreadTextGenerationInput,
    ) => requestTextGenerationRetry(context.orchestrationEngine, input, context.serverSettings),
    [WS_METHODS.serverStartHandoffJob]: (input: {
      readonly threadId: ThreadId;
      readonly focus?: string | undefined;
    }) =>
      observeRpcEffect(WS_METHODS.serverStartHandoffJob, context.handoffJobs.startJob(input), {
        "rpc.aggregate": "server",
      }),
    [WS_METHODS.serverGetHandoffJob]: (input: { readonly jobId: string }) =>
      observeRpcEffect(WS_METHODS.serverGetHandoffJob, context.handoffJobs.getJob(input.jobId), {
        "rpc.aggregate": "server",
      }),
    [WS_METHODS.serverCreateMobileRemotePairing]: (input: {
      readonly scope: "read-only" | "approve-only" | "thread-control";
      readonly baseUrl: string;
      readonly backendBaseUrl: string;
    }) =>
      observeRpcEffect(
        WS_METHODS.serverCreateMobileRemotePairing,
        createLegacyMobilePairing(
          context.config.mode,
          (value) => context.mobileRemoteControl.createPairing(value),
          input,
        ).pipe(
          Effect.mapError(
            (cause) =>
              new ServerMobileRemoteError({
                message: cause.message || "Failed to create mobile pairing.",
                cause,
              }),
          ),
        ),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverListMobileRemoteSessions]: (_input: unknown) =>
      observeRpcEffect(
        WS_METHODS.serverListMobileRemoteSessions,
        context.mobileRemoteControl.listSessions.pipe(
          Effect.map((sessions) => ({ sessions })),
          Effect.mapError(
            (cause) =>
              new ServerMobileRemoteError({
                message: cause.message || "Failed to list mobile sessions.",
                cause,
              }),
          ),
        ),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverRevokeMobileRemoteSession]: (input: { readonly sessionId: string }) =>
      observeRpcEffect(
        WS_METHODS.serverRevokeMobileRemoteSession,
        context.mobileRemoteControl.revokeSession(input.sessionId).pipe(
          Effect.mapError(
            (cause) =>
              new ServerMobileRemoteError({
                message: cause.message || "Failed to revoke mobile session.",
                cause,
              }),
          ),
        ),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverUpsertKeybinding]: (
      rule: Parameters<WsRpcContext["keybindings"]["upsertKeybindingRule"]>[0],
    ) =>
      observeRpcEffect(
        WS_METHODS.serverUpsertKeybinding,
        Effect.gen(function* () {
          const keybindingsConfig = yield* context.keybindings.upsertKeybindingRule(rule);
          return { keybindings: keybindingsConfig, issues: [] };
        }),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverGetEditableKeybindings]: (_input: unknown) =>
      observeRpcEffect(
        WS_METHODS.serverGetEditableKeybindings,
        context.keybindings.getEditableSnapshot,
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverEditKeybindings]: (
      input: Parameters<WsRpcContext["keybindings"]["editRules"]>[0],
    ) =>
      observeRpcEffect(WS_METHODS.serverEditKeybindings, context.keybindings.editRules(input), {
        "rpc.aggregate": "server",
      }),
    [WS_METHODS.subscribeServerConfig]: (_input: unknown) =>
      observeRpcStreamEffect(
        WS_METHODS.subscribeServerConfig,
        makeServerConfigUpdateStream({
          loadServerConfig: context.loadServerConfig,
          keybindings: context.keybindings,
          fullAuthority: true,
          providerRegistry: context.providerRegistry,
          discoveryRegistry: context.discoveryRegistry,
          serverSettings: context.serverSettings,
        }),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.subscribeServerLifecycle]: (_input: unknown) =>
      observeRpcStreamEffect(
        WS_METHODS.subscribeServerLifecycle,
        Effect.gen(function* () {
          const snapshot = yield* context.lifecycleEvents.snapshot;
          const snapshotEvents = Array.from(snapshot.events).toSorted(
            (left, right) => left.sequence - right.sequence,
          );
          const liveEvents = context.lifecycleEvents.stream.pipe(
            Stream.filter((event) => event.sequence > snapshot.sequence),
          );
          return Stream.concat(Stream.fromIterable(snapshotEvents), liveEvents);
        }),
        { "rpc.aggregate": "server" },
      ),
  };
}
import { requestTextGenerationRetry } from "./wsRetryTextGeneration.ts";

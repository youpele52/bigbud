import { makeClaudeModeSetter } from "./Adapter.modes.ts";
import { isolatedClaudeStart } from "./Adapter.destination.session.ts";
import {
  query,
  type Options as ClaudeQueryOptions,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { ThreadId } from "@bigbud/contracts";
import { Deferred, Effect, FileSystem, Layer } from "effect";

import { ServerConfig } from "../../../startup/config.ts";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import {
  ProviderAdapterRequestError,
  ProviderAdapterSessionClosedError,
  ProviderAdapterSessionNotFoundError,
  type ProviderAdapterError,
} from "../../Errors.ts";
import { makeClaudeSendTurn } from "./Adapter.sendTurn.ts";
import { ClaudeAdapter, type ClaudeAdapterShape } from "../../Services/Claude/Adapter.ts";
import { unavailableActiveTurnInspection } from "../../providerActiveTurnInspection.ts";
import { makeEventNdjsonLogger } from "../EventNdjsonLogger.ts";
import type * as RequestLedger from "./Adapter.requestLedger.ts";
import {
  PROVIDER,
  type ClaudeAdapterLiveOptions,
  type ClaudeQueryRuntime,
  type ClaudeSessionContext,
} from "./Adapter.types.ts";
import { isLiveClaudeSession } from "./Adapter.sessionLookup.ts";
import { makeStreamHandlers } from "./Adapter.stream.ts";
import { makeBuildUserMessageEffect } from "./Adapter.session.message.ts";
import { claudeMcpDelivery } from "./Adapter.mcpDelivery.ts";
import { makeStartSession } from "./Adapter.session.ts";
import { makeClaudeMaintenanceDecision } from "./Adapter.maintenanceDecision.ts";
import { makeClaudeControlOperations } from "./Adapter.controls.ts";
import { makeClaudeEventRuntime } from "./Adapter.events.ts";

import { PROVIDER_SUBAGENT_CAPABILITIES } from "../../providerSubagents.capabilities.ts";
export type { ClaudeAdapterLiveOptions };

export const makeClaudeAdapter = Effect.fn("makeClaudeAdapter")(function* (
  options?: ClaudeAdapterLiveOptions,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const serverConfig = yield* ServerConfig;
  const nativeEventLogger =
    options?.nativeEventLogger ??
    (options?.nativeEventLogPath !== undefined
      ? yield* makeEventNdjsonLogger(options.nativeEventLogPath, {
          stream: "native",
        })
      : undefined);

  const createQuery =
    options?.createQuery ??
    ((input: {
      readonly prompt: AsyncIterable<SDKUserMessage>;
      readonly options: ClaudeQueryOptions;
    }): ClaudeQueryRuntime => query({ prompt: input.prompt, options: input.options }));

  const sessions = new Map<ThreadId, ClaudeSessionContext>();
  const serverSettingsService = yield* ServerSettingsService;
  const eventRuntime = yield* makeClaudeEventRuntime(sessions);
  const { makeEventStamp, nowIso, offerRuntimeEvent } = eventRuntime;

  const streamHandlers = makeStreamHandlers({
    makeEventStamp,
    offerRuntimeEvent,
    nowIso,
    sessions,
  });

  const nativeStart = makeStartSession({
    ...(options?.probeMcpDelivery
      ? { probeMcpDelivery: options.probeMcpDelivery }
      : !options?.createQuery
        ? { probeMcpDelivery: claudeMcpDelivery }
        : {}),
    ...(options?.remoteWorkspaceReadinessProbe
      ? { remoteWorkspaceReadinessProbe: options.remoteWorkspaceReadinessProbe }
      : {}),
    fileSystem,
    serverConfig,
    serverSettingsService,
    ...(options?.harness ? { harness: options.harness } : {}),
    ...(options?.resolveHarness ? { resolveHarness: options.resolveHarness } : {}),
    nativeEventLogger,
    createQuery,
    sessions,
    makeEventStamp,
    offerRuntimeEvent,
    nowIso,
    streamHandlers,
  });

  const startSession = isolatedClaudeStart(
    { sessions, makeEventStamp, offerRuntimeEvent, nowIso, streamHandlers, serverSettingsService },
    nativeStart,
    !!(options?.resolveHarness || options?.harness || options?.createQuery),
  );

  const runMaintenanceDecision = makeClaudeMaintenanceDecision({
    serverSettingsService,
    ...(options?.harness ? { harness: options.harness } : {}),
    ...(options?.resolveHarness ? { resolveHarness: options.resolveHarness } : {}),
    createQuery,
  });

  const buildUserMessageEffect = makeBuildUserMessageEffect({ fileSystem, serverConfig });

  const requireSession = (
    threadId: ThreadId,
  ): Effect.Effect<ClaudeSessionContext, ProviderAdapterError> => {
    const context = sessions.get(threadId);
    if (!context) {
      return Effect.fail(
        new ProviderAdapterSessionNotFoundError({
          provider: PROVIDER,
          threadId,
          failureClass: "session-dead",
        }),
      );
    }
    // Checked before anything is written, so the turn never started (plan D12).
    if (!isLiveClaudeSession(context)) {
      return Effect.fail(
        new ProviderAdapterSessionClosedError({
          provider: PROVIDER,
          threadId,
          failureClass: "session-dead",
        }),
      );
    }
    return Effect.succeed(context);
  };

  const sendTurn = makeClaudeSendTurn({
    sessions,
    requireSession,
    buildUserMessage: buildUserMessageEffect,
    completeTurn: streamHandlers.completeTurn,
    events: eventRuntime,
  });

  const { interruptTurn, mcp, readThread, rollbackThread, stopSubagent } =
    makeClaudeControlOperations({ requireSession });

  const respondToRequest: ClaudeAdapterShape["respondToRequest"] = Effect.fn("respondToRequest")(
    function* (threadId, requestId, decision) {
      const context = yield* requireSession(threadId);
      const pending = context.pendingApprovals.get(requestId);
      if (!pending) {
        const resolved = context.resolvedApprovals.get(requestId);
        if (resolved === decision) return;
        if (resolved !== undefined) {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "item/requestApproval/decision",
            detail: `Approval request ${requestId} was already resolved with a different decision.`,
          });
        }
        return yield* new ProviderAdapterRequestError({
          provider: PROVIDER,
          method: "item/requestApproval/decision",
          detail: `Unknown pending approval request: ${requestId}`,
        });
      }

      const ledgerEntry = context.requestLedger.get(requestId);
      if (ledgerEntry?.kind === "approval" && ledgerEntry.state === "pending") {
        (ledgerEntry as RequestLedger.PendingApprovalLedgerEntry).uiDecision = decision;
      }

      context.pendingApprovals.delete(requestId);
      context.resolvedApprovals.set(requestId, decision);
      context.resolvedApprovalSuggestions.set(requestId, pending.suggestions ?? []);
      while (context.resolvedApprovals.size > 500) {
        const oldest = context.resolvedApprovals.keys().next().value;
        if (oldest === undefined) break;
        context.resolvedApprovals.delete(oldest);
        context.resolvedApprovalSuggestions.delete(oldest);
        context.appliedSessionPermissionRequests.delete(oldest);
      }
      yield* Deferred.succeed(pending.decision, decision);
    },
  );

  const respondToUserInput: ClaudeAdapterShape["respondToUserInput"] = Effect.fn(
    "respondToUserInput",
  )(function* (threadId, requestId, answers) {
    const context = yield* requireSession(threadId);
    const pending = context.pendingUserInputs.get(requestId);
    if (!pending) {
      const resolved = context.resolvedUserInputs.get(requestId);
      if (resolved && JSON.stringify(resolved) === JSON.stringify(answers)) return;
      if (resolved) {
        return yield* new ProviderAdapterRequestError({
          provider: PROVIDER,
          method: "item/tool/respondToUserInput",
          detail: `User-input request ${requestId} was already resolved with different answers.`,
        });
      }
      return yield* new ProviderAdapterRequestError({
        provider: PROVIDER,
        method: "item/tool/respondToUserInput",
        detail: `Unknown pending user-input request: ${requestId}`,
      });
    }

    const ledgerEntry = context.requestLedger.get(requestId);
    if (ledgerEntry?.kind === "user-input" && ledgerEntry.state === "pending") {
      (ledgerEntry as RequestLedger.PendingUserInputLedgerEntry).uiAnswers = answers;
    }

    context.pendingUserInputs.delete(requestId);
    context.resolvedUserInputs.set(requestId, answers);
    while (context.resolvedUserInputs.size > 500) {
      const oldest = context.resolvedUserInputs.keys().next().value;
      if (oldest === undefined) break;
      context.resolvedUserInputs.delete(oldest);
    }
    yield* Deferred.succeed(pending.answers, answers);
  });

  const stopSession: ClaudeAdapterShape["stopSession"] = Effect.fn("stopSession")(
    function* (threadId) {
      const context = yield* requireSession(threadId);
      yield* streamHandlers.stopSessionInternal(context, {
        emitExitEvent: true,
      });
    },
  );

  const listSessions: ClaudeAdapterShape["listSessions"] = () =>
    Effect.sync(() => Array.from(sessions.values(), ({ session }) => ({ ...session })));

  const hasSession: ClaudeAdapterShape["hasSession"] = (threadId) =>
    Effect.sync(() => {
      const context = sessions.get(threadId);
      return context !== undefined && isLiveClaudeSession(context);
    });

  const stopAll: ClaudeAdapterShape["stopAll"] = () =>
    Effect.forEach(
      sessions,
      ([, context]) =>
        streamHandlers.stopSessionInternal(context, {
          emitExitEvent: true,
        }),
      { discard: true },
    );

  yield* Effect.addFinalizer(() =>
    Effect.forEach(
      sessions,
      ([, context]) =>
        streamHandlers.stopSessionInternal(context, {
          emitExitEvent: false,
        }),
      { discard: true },
    ).pipe(Effect.tap(() => eventRuntime.shutdown)),
  );

  return {
    provider: PROVIDER,
    capabilities: {
      sessionModelSwitch: "in-session",
      subagents: PROVIDER_SUBAGENT_CAPABILITIES.claudeAgent,
      nativePromptSuggestions: true,
      sessionRecovery: "resume-restart",
      conversationRewind: "unsupported",
      conversationFork: "unsupported",
    },
    mcp,
    runMaintenanceDecision,
    startSession,
    sendTurn,
    interruptTurn,
    stopSubagent,
    inspectActiveTurn: unavailableActiveTurnInspection("claudeAgent"),
    readThread,
    rollbackThread,
    respondToRequest,
    respondToUserInput,
    stopSession,
    setProviderModes: makeClaudeModeSetter((id) => sessions.get(id)),
    listSessions,
    hasSession,
    stopAll,
    get streamEvents() {
      return eventRuntime.stream;
    },
  } satisfies ClaudeAdapterShape;
});

export const ClaudeAdapterLive = Layer.effect(ClaudeAdapter, makeClaudeAdapter());

export function makeClaudeAdapterLive(options?: ClaudeAdapterLiveOptions) {
  return Layer.effect(ClaudeAdapter, makeClaudeAdapter(options));
}

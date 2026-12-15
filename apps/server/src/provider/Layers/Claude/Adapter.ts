import {
  query,
  type Options as ClaudeQueryOptions,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { type ProviderSendTurnInput, ThreadId, TurnId } from "@bigbud/contracts";
import { resolveApiModelId } from "@bigbud/shared/model";
import { Deferred, Effect, FileSystem, Layer, Queue, Random } from "effect";

import { ServerConfig } from "../../../startup/config.ts";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import {
  ProviderAdapterRequestError,
  ProviderAdapterSessionClosedError,
  ProviderAdapterSessionNotFoundError,
  ProviderAdapterValidationError,
  type ProviderAdapterError,
} from "../../Errors.ts";
import { pendingClaudeInteractionTurnRefusal } from "./Adapter.approval.lifecycle.ts";
import { ClaudeAdapter, type ClaudeAdapterShape } from "../../Services/Claude/Adapter.ts";
import { unavailableActiveTurnInspection } from "../../providerActiveTurnInspection.ts";
import { makeEventNdjsonLogger } from "../EventNdjsonLogger.ts";
import type * as RequestLedger from "./Adapter.requestLedger.ts";
import {
  PROVIDER,
  type ClaudeAdapterLiveOptions,
  type ClaudeQueryRuntime,
  type ClaudeSessionContext,
  type ClaudeTurnState,
} from "./Adapter.types.ts";
import { isLiveClaudeSession } from "./Adapter.sessionLookup.ts";
import { makeStreamHandlers } from "./Adapter.stream.ts";
import { makeBuildUserMessageEffect } from "./Adapter.session.message.ts";
import { canReadManagedProviderPaths } from "../../../attachments/providerAttachments.managed.ts";
import { makeStartSession } from "./Adapter.session.ts";
import { makeClaudeMaintenanceDecision } from "./Adapter.maintenanceDecision.ts";
import { applyClaudeRuntimeTraits } from "./Adapter.session.traits.ts";
import { toRequestError } from "./Adapter.utils.ts";
import { rememberBoundedIdentity } from "./Adapter.dedup.ts";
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

  const startSession: ClaudeAdapterShape["startSession"] = makeStartSession({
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

  const sendTurn: ClaudeAdapterShape["sendTurn"] = Effect.fn("sendTurn")(function* (input) {
    const context = yield* requireSession(input.threadId);
    const modelSelection =
      input.modelSelection?.provider === "claudeAgent" ? input.modelSelection : undefined;

    if (context.pendingApprovals.size > 0 || context.pendingUserInputs.size > 0) {
      return yield* pendingClaudeInteractionTurnRefusal(context);
    }

    if (context.turnState) {
      if (!context.turnState.synthetic) {
        return yield* new ProviderAdapterValidationError({
          provider: PROVIDER,
          operation: "sendTurn",
          issue: `Turn '${context.turnState.turnId}' is already active. Interrupt or wait for it to complete before starting another turn.`,
        });
      }
      // Only the explicitly marked background turn is safe to close here.
      yield* streamHandlers.completeTurn(context, "completed");
    }

    if (modelSelection?.model) {
      const apiModelId = resolveApiModelId(modelSelection);
      if (context.currentApiModelId !== apiModelId) {
        yield* Effect.tryPromise({
          try: () => context.query.setModel(apiModelId),
          catch: (cause) => toRequestError(input.threadId, "turn/setModel", cause),
        });
        context.currentApiModelId = apiModelId;
      }
      context.session = {
        ...context.session,
        model: modelSelection.model,
      };
    }

    if (modelSelection) {
      yield* applyClaudeRuntimeTraits({ context, modelSelection, threadId: input.threadId });
    }

    // Apply interaction mode by switching the SDK's permission mode.
    // "plan" maps directly to the SDK's "plan" permission mode;
    // "default" restores the session's original permission mode.
    // When interactionMode is absent we leave the current mode unchanged.
    const requestedPermissionMode =
      input.interactionMode === "plan"
        ? "plan"
        : input.interactionMode === "default"
          ? (context.basePermissionMode ?? "default")
          : undefined;
    if (requestedPermissionMode && context.effectivePermissionMode !== requestedPermissionMode) {
      yield* Effect.tryPromise({
        try: () => context.query.setPermissionMode(requestedPermissionMode),
        catch: (cause) => toRequestError(input.threadId, "turn/setPermissionMode", cause),
      });
      context.effectivePermissionMode = requestedPermissionMode;
    }

    const turnId = TurnId.makeUnsafe(yield* Random.nextUUIDv4);
    const turnState: ClaudeTurnState = {
      turnId,
      synthetic: false,
      startedAt: yield* nowIso,
      items: [],
      assistantTextBlocks: new Map(),
      assistantTextBlockOrder: [],
      capturedProposedPlanKeys: new Set(),
      nextSyntheticAssistantBlockIndex: -1,
    };

    const updatedAt = yield* nowIso;
    context.turnState = turnState;
    context.session = {
      ...context.session,
      status: "running",
      activeTurnId: turnId,
      updatedAt,
    };

    const turnStartedStamp = yield* makeEventStamp();
    yield* offerRuntimeEvent(context, {
      type: "turn.started",
      eventId: turnStartedStamp.eventId,
      provider: PROVIDER,
      createdAt: turnStartedStamp.createdAt,
      threadId: context.session.threadId,
      turnId,
      payload: modelSelection?.model ? { model: modelSelection.model } : {},
      providerRefs: {},
    });

    const message = yield* buildUserMessageEffect(
      input as ProviderSendTurnInput,
      canReadManagedProviderPaths(context.session),
    );

    if (message.uuid) {
      rememberBoundedIdentity(context.queuedUserMessageIds, message.uuid, 500);
    }

    yield* Queue.offer(context.promptQueue, {
      type: "message",
      message,
    }).pipe(Effect.mapError((cause) => toRequestError(input.threadId, "turn/start", cause)));

    return {
      threadId: context.session.threadId,
      turnId,
      ...(context.session.resumeCursor !== undefined
        ? { resumeCursor: context.session.resumeCursor }
        : {}),
    };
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

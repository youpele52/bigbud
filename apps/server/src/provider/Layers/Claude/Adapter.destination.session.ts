import { Effect, Queue } from "effect";
import type {
  ProviderSession,
  ProviderSessionStartInput,
} from "@bigbud/contracts/orchestration/provider.ts";
import { resolveApiModelId } from "@bigbud/shared/model";
import { isLocalExecutionTarget } from "../../../executionTargets.ts";
import { ProviderAdapterProcessError, ProviderAdapterValidationError } from "../../Errors.ts";
import type { ClaudeAdapterShape } from "../../Services/Claude/Adapter.ts";
import {
  ClaudeDestinationRuntime,
  isIsolatedClaudeCursor,
  privateClaudeSessionQuery,
} from "./Adapter.destination.ts";
import { qualifyClaudeSandbox } from "./Adapter.destination.sandbox.ts";
import type { SessionStartDeps } from "./Adapter.session.types.ts";
import { startSessionRuntimeStream, emitSessionRuntimeEvents } from "./Adapter.session.runtime.ts";
import { makeClaudeTaskState } from "./Adapter.tasks.ts";
import type { ClaudeSessionContext, PromptQueueItem } from "./Adapter.types.ts";

// A fresh CLI is started for each prompt. The durable marker forbids a native
// resume; it contains neither the transient SDK session ID nor any authority.
export function isolatedClaudeStart(
  deps: Pick<
    SessionStartDeps,
    | "sessions"
    | "makeEventStamp"
    | "offerRuntimeEvent"
    | "streamHandlers"
    | "nowIso"
    | "serverSettingsService"
  >,
  native: ClaudeAdapterShape["startSession"],
  alternateHarness: boolean,
): ClaudeAdapterShape["startSession"] {
  const fenced = new Set<string>();
  return Effect.fn("Claude.isolatedStart")(function* (input: ProviderSessionStartInput) {
    const runtime = yield* ClaudeDestinationRuntime;
    const { threadId, sessionEpoch, modelSelection, cwd } = input;
    if (!runtime && !fenced.has(threadId) && !isIsolatedClaudeCursor(input.resumeCursor))
      return yield* native(input);
    if (
      !runtime ||
      runtime.threadId !== threadId ||
      alternateHarness ||
      input.runtimeMode !== "approval-required" ||
      sessionEpoch === undefined ||
      !cwd ||
      (input.provider && input.provider !== "claudeAgent") ||
      !isLocalExecutionTarget(input.providerRuntimeExecutionTargetId ?? input.executionTargetId) ||
      !isLocalExecutionTarget(input.workspaceExecutionTargetId ?? input.executionTargetId) ||
      (input.resumeCursor != null && !isIsolatedClaudeCursor(input.resumeCursor)) ||
      modelSelection?.provider !== "claudeAgent" ||
      deps.sessions.has(threadId)
    ) {
      return yield* new ProviderAdapterValidationError({
        provider: "claudeAgent",
        operation: "startSession",
        issue:
          "Isolated Claude requires explicit opt-in, a local approval-required session and a selected Claude model. No native fallback.",
      });
    }
    fenced.add(threadId);
    const failure = (cause: unknown) =>
      new ProviderAdapterProcessError({
        provider: "claudeAgent",
        threadId,
        detail: "The private Claude runtime could not be qualified.",
        cause,
      });
    const model = resolveApiModelId(modelSelection);
    const settings = yield* deps.serverSettingsService.getSettings.pipe(Effect.mapError(failure));
    const sandbox = yield* Effect.tryPromise({
      try: () =>
        qualifyClaudeSandbox(settings.providers.claudeAgent.binaryPath, runtime.endpoint, cwd),
      catch: failure,
    });
    const startedAt = yield* deps.nowIso;
    const session: ProviderSession = {
      threadId,
      sessionEpoch,
      provider: "claudeAgent",
      status: "ready",
      runtimeMode: "approval-required",
      cwd,
      providerRuntimeExecutionTargetId: "local",
      workspaceExecutionTargetId: "local",
      executionTargetId: "local",
      model: modelSelection.model,
      resumeCursor: { threadId, isolatedClaude: true },
      createdAt: startedAt,
      updatedAt: startedAt,
    };
    const promptQueue = yield* Queue.unbounded<PromptQueueItem>();
    const transport = privateClaudeSessionQuery(threadId, sandbox, runtime.endpoint, model);
    const context: ClaudeSessionContext = {
      session,
      sessionEpoch,
      promptQueue,
      query: transport.query,
      streamFiber: undefined,
      startedAt,
      basePermissionMode: "dontAsk",
      effectivePermissionMode: "dontAsk",
      currentApiModelId: model,
      currentEffort: undefined,
      currentFastMode: false,
      currentThinking: undefined,
      currentUltracode: false,
      resumeSessionId: undefined,
      pendingApprovals: new Map(),
      pendingUserInputs: new Map(),
      resolvedApprovals: new Map(),
      resolvedApprovalSuggestions: new Map(),
      requestLedger: new Map(),
      appliedSessionPermissionRequests: new Set(),
      resolvedUserInputs: new Map(),
      turns: [],
      inFlightTools: new Map(),
      taskState: makeClaudeTaskState(),
      lastPlanFingerprint: undefined,
      turnState: undefined,
      lastKnownContextWindow: undefined,
      lastKnownTokenUsage: undefined,
      lastAssistantUuid: undefined,
      lastInterruptReceipt: undefined,
      queuedUserMessageIds: new Set(),
      lastThreadStartedId: undefined,
      seenNativeMessageIds: new Set(),
      mcpStatuses: [],
      requiredMcpServerNames: new Set(),
      modernTaskExposure: false,
      providerSubagentsSupported: false,
      forwardSubagentText: false,
      agentModels: undefined,
      agentToolInputs: new Map(),
      mcpControlsEnabled: false,
      refreshMcpStatuses: undefined,
      stopped: false,
    };
    const runFork = Effect.runForkWith(yield* Effect.context());
    yield* Effect.try({
      try: () => {
        if (deps.sessions.has(threadId)) throw new Error("Concurrent Claude session start.");
        transport.register(context);
        deps.sessions.set(threadId, context);
      },
      catch: failure,
    });
    yield* startSessionRuntimeStream(deps)({
      context,
      runFork,
      logNativeSdkMessage: () => Effect.void,
    }).pipe(
      Effect.andThen(
        emitSessionRuntimeEvents(deps)({
          context,
          threadId,
          resumeCursor: session.resumeCursor,
          apiModelId: model,
          cwd,
          effectiveEffort: undefined,
          permissionMode: "dontAsk",
          dangerousPermissionBypass: false,
          fastMode: false,
        }),
      ),
      Effect.onError(() =>
        deps.streamHandlers.stopSessionInternal(context, { emitExitEvent: false }),
      ),
    );
    return { ...session };
  });
}

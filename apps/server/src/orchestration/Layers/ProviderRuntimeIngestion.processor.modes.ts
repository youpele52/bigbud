import {
  EventId,
  type OrchestrationThread,
  type ProviderRuntimeEvent,
  type OrchestrationEvent,
} from "@bigbud/contracts";
import { Effect, Schema } from "effect";
import { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import {
  deriveProviderModes,
  providerModeSelectionsEqual,
  selectionFromLegacy,
  validateProviderModeSelection,
  requiredAccessForSelection,
  RUNTIME_MODE_RANK,
} from "@bigbud/shared/providerModes";
import {
  currentModeGroups,
  checkedProviderModes,
  restrictedModes,
} from "../providerModeGroups.current.ts";
import { qualifiedModeGroups } from "../../provider/providerModeDiscovery.ts";
import type { OrchestrationEngineShape } from "../Services/OrchestrationEngine.ts";
import { serverCommandId } from "./ProviderCommandReactorHelpers.ts";

import type { RuntimeProcessorServices } from "./ProviderRuntimeIngestion.processor.ts";
const prefix = "provider-mode:";
const RequestId = Schema.Struct({ requestId: Schema.String });
const Request = Schema.Struct({
  requestId: Schema.String,
  sessionEpoch: Schema.Number,
  provider: Schema.String,
  stoppedForSafety: Schema.optional(Schema.Boolean),
  selection: ProviderModeSelection,
  previous: ProviderModeSelection,
});

export function agentModeChange(
  thread: OrchestrationThread,
  event: ProviderRuntimeEvent,
  groups = qualifiedModeGroups(event.provider),
) {
  if (
    event.type !== "session.configured" ||
    !thread.session ||
    thread.session.status === "stopped" ||
    event.provider !== thread.session.providerName ||
    (event.sessionEpoch ?? 0) !== (thread.session.sessionEpoch ?? 0)
  )
    return;
  const id = event.payload.config.providerModeId;
  if (typeof id !== "string" || thread.pendingSelection?.mode?.option === id) return;

  const mode = groups.find((group) => group.id === "mode" && group.origin === "native");
  const option = mode?.options.find((row) => row.id === id && row.available !== false);
  if (!mode || !option) return;
  const previous =
    thread.providerModeSelection ??
    selectionFromLegacy(groups, thread.runtimeMode, thread.interactionMode);
  if (!previous || !checkedProviderModes(groups, previous) || previous.mode?.option === id) return;
  const selection = {
    ...previous,
    mode: {
      option: id,
      ...(option.interaction === "plan" && mode.carriesAccess && previous.mode
        ? { base: previous.mode.option }
        : {}),
    },
  };
  if (validateProviderModeSelection(groups, selection).length) return;
  const modes = deriveProviderModes(groups, selection);
  const higher =
    RUNTIME_MODE_RANK[modes.runtimeMode] > RUNTIME_MODE_RANK[thread.runtimeMode] ||
    RUNTIME_MODE_RANK[requiredAccessForSelection(groups, selection)] >
      RUNTIME_MODE_RANK[requiredAccessForSelection(groups, previous)];
  return { higher, selection, previous, modes, label: option.label };
}

export const ingestAgentMode = Effect.fn("ingestAgentMode")(function* (
  {
    orchestrationEngine: engine,
    providerService,
  }: Pick<RuntimeProcessorServices, "orchestrationEngine" | "providerService">,
  thread: OrchestrationThread,
  event: ProviderRuntimeEvent,
) {
  const groups = yield* currentModeGroups(event.provider);
  if (
    (event.provider === "cursor" || event.provider === "devin") &&
    event.type === "session.configured" &&
    thread.session &&
    thread.session.providerName === event.provider &&
    thread.session.status !== "stopped" &&
    (event.sessionEpoch ?? 0) === (thread.session.sessionEpoch ?? 0) &&
    typeof event.payload.config.providerModeId === "string" &&
    (!groups
      .find((group) => group.id === "mode")
      ?.options.some(
        (option) => option.id === event.payload.config.providerModeId && option.available !== false,
      ) ||
      (thread.providerModeSelection && !checkedProviderModes(groups, thread.providerModeSelection)))
  ) {
    const threadId = thread.id,
      createdAt = event.createdAt;
    const sessionEpoch = event.sessionEpoch ?? 0;
    yield* providerService.stopSession({ threadId, sessionEpoch });
    yield* engine.dispatch({
      type: "thread.session.set",
      createdAt,
      threadId,
      expectedSessionEpoch: sessionEpoch,
      commandId: serverCommandId("agent-mode-unavailable"),
      session: { ...thread.session, status: "stopped", activeTurnId: null, updatedAt: createdAt },
    });
    if (thread.pendingSelection && thread.providerModeSelection)
      yield* engine.dispatch({
        type: "thread.provider-modes.confirm",
        commandId: serverCommandId("agent-mode-cancel"),
        threadId,
        createdAt,
        expected: thread.pendingSelection,
        expectedSessionEpoch: null,
        selection: thread.providerModeSelection,
        ...restrictedModes,
      });
    yield* engine.dispatch({
      type: "thread.activity.append",
      commandId: serverCommandId("agent-mode-warning"),
      createdAt,
      threadId,
      activity: {
        id: EventId.make(crypto.randomUUID()),
        tone: "info",
        kind: "provider.mode-change-failed",
        summary: "The provider reported an unavailable mode. The session was stopped for safety.",
        payload: { severity: "warning" },
        turnId: null,
        createdAt,
      },
    });
    return;
  }
  const next = agentModeChange(thread, event, groups);
  if (!next) return;
  const threadId = thread.id,
    createdAt = event.createdAt;
  if (!next.higher) {
    // A competing native change invalidates a setter that has yet to confirm.
    if (thread.pendingSelection) {
      yield* engine.dispatch({
        type: "thread.provider-modes.confirm",
        commandId: serverCommandId("agent-mode-interrupted"),
        threadId,
        createdAt,
        expected: thread.pendingSelection,
        expectedSessionEpoch: event.sessionEpoch ?? 0,
        selection: next.selection,
        ...next.modes,
      });
      return;
    }
    yield* engine.dispatch({
      type: "thread.provider-modes.set",
      commandId: serverCommandId("agent-mode-observed"),
      threadId,
      createdAt,
      selection: next.selection,
      ...next.modes,
    });
    return;
  }
  const requestId = prefix + event.eventId;
  if (
    thread.activities.some(
      (activity) =>
        activity.kind === "approval.requested" &&
        Schema.is(RequestId)(activity.payload) &&
        activity.payload.requestId === requestId,
    )
  )
    return;
  // These notifications describe an already applied change. Restore the native
  // session first, or end this exact epoch when the provider cannot roll back.
  const sessionEpoch = event.sessionEpoch ?? 0;
  const active = (yield* providerService.listSessions()).find(
    (session) => session.threadId === threadId,
  );
  if (!active || active.provider !== event.provider || (active.sessionEpoch ?? 0) !== sessionEpoch)
    return;
  const restore = providerService.setProviderModes;
  const restored =
    !thread.pendingSelection && restore && !active.activeTurnId && active.status === "ready"
      ? yield* restore(active, {
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
          providerModeSelection: next.previous,
        }).pipe(
          Effect.timeout("3 seconds"),
          Effect.catchCause(() => Effect.succeed(undefined)),
        )
      : undefined;
  const stoppedForSafety = !restored || restored.runtimeMode !== thread.runtimeMode;
  if (stoppedForSafety) {
    yield* providerService.stopSession({ threadId, sessionEpoch });
    // With a setter still in flight, stopping the epoch prevents a late native
    // write. Consume its conditional confirmation before offering approval.
    if (thread.pendingSelection)
      yield* engine.dispatch({
        type: "thread.provider-modes.confirm",
        commandId: serverCommandId("agent-mode-interrupted"),
        threadId,
        createdAt,
        expected: thread.pendingSelection,
        expectedSessionEpoch: null,
        selection: next.previous,
        ...deriveProviderModes(groups, next.previous),
      });
    if (thread.session)
      yield* engine.dispatch({
        type: "thread.session.set",
        threadId,
        createdAt,
        commandId: serverCommandId("agent-mode-stop"),
        session: { ...thread.session, status: "stopped", activeTurnId: null, updatedAt: createdAt },
        expectedSessionEpoch: sessionEpoch,
      });
  }
  const detail =
    (stoppedForSafety ? "The session was stopped to keep your current access. " : "") +
    `Allow the provider to switch to ${next.label}? This grants more permission for this thread.`;
  yield* engine.dispatch({
    type: "thread.activity.append",
    commandId: serverCommandId("agent-mode-request"),
    threadId,
    createdAt,
    activity: {
      id: EventId.make(crypto.randomUUID()),
      tone: "approval",
      kind: "approval.requested",
      summary: "Provider requested more access",
      payload: {
        requestId,
        requestType: "permissions_approval",
        sessionApprovalAvailable: false,
        detail,
        sessionEpoch: event.sessionEpoch ?? 0,
        provider: event.provider,
        previous: next.previous,
        stoppedForSafety,
        selection: next.selection,
      },
      turnId: null,
      createdAt,
    },
  });
});

export const respondToAgentMode = Effect.fn("respondToAgentMode")(function* (
  engine: OrchestrationEngineShape,
  thread: OrchestrationThread,
  event: Extract<OrchestrationEvent, { type: "thread.approval-response-requested" }>,
) {
  const { requestId, decision, createdAt, threadId } = event.payload;
  if (!requestId.startsWith(prefix)) return false;
  if (
    thread.activities.some(
      (activity) =>
        activity.kind === "approval.resolved" &&
        Schema.is(RequestId)(activity.payload) &&
        activity.payload.requestId === requestId,
    )
  )
    return true;
  const request = thread.activities.findLast(
    (activity) =>
      activity.kind === "approval.requested" &&
      Schema.is(Request)(activity.payload) &&
      activity.payload.requestId === requestId,
  )?.payload;
  if (!Schema.is(Request)(request)) return true;
  const valid =
    thread.session &&
    (thread.session.status !== "stopped" || request.stoppedForSafety) &&
    thread.session.providerName === request.provider &&
    (thread.session.sessionEpoch ?? 0) === request.sessionEpoch &&
    !thread.pendingSelection &&
    request.provider === thread.modelSelection.provider;
  const provider = thread.modelSelection.provider;
  if (provider === "kilocode") return true;
  const groups = yield* currentModeGroups(provider);
  const previous =
    thread.providerModeSelection ??
    selectionFromLegacy(groups, thread.runtimeMode, thread.interactionMode);
  const accepted =
    valid &&
    decision === "accept" &&
    provider === request.provider &&
    providerModeSelectionsEqual(previous, request.previous) &&
    !!checkedProviderModes(groups, request.previous) &&
    !validateProviderModeSelection(groups, request.selection).length;
  yield* engine.dispatch({
    type: "thread.activity.append",
    threadId,
    commandId: serverCommandId("agent-mode-resolved"),
    createdAt,
    activity: {
      id: EventId.make(crypto.randomUUID()),
      tone: "approval",
      kind: "approval.resolved",
      summary: accepted ? "Provider mode approved" : "Provider mode not changed",
      payload: { requestId, decision: accepted ? decision : "decline" },
      turnId: null,
      createdAt,
    },
  });
  if (accepted) {
    const confirmLive =
      !request.stoppedForSafety && groups.some((group) => group.apply === "in-session");
    yield* engine.dispatch({
      type: "thread.provider-modes.set",
      threadId,
      commandId: serverCommandId("agent-mode-approved"),
      createdAt,
      ...(confirmLive
        ? {
            selection: request.previous,
            pendingSelection: request.selection,
            runtimeMode: thread.runtimeMode,
            interactionMode: thread.interactionMode,
          }
        : {
            selection: request.selection,
            ...deriveProviderModes(groups, request.selection),
          }),
    });
  }
  return true;
});

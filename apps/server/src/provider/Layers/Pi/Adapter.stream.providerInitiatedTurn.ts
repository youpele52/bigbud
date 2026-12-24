/**
 * Pi turns started by Pi itself, for example when a background subagent finishes after the
 * user's turn settled and the parent replies on its own. Parent output that arrives with no
 * active turn opens a provider-initiated turn instead of being appended to the last one. Pi's
 * normal `agent_end` / `agent_settled` handling closes it; a new user send closes it first.
 */
import { randomUUID } from "node:crypto";

import { EventId, TurnId } from "@bigbud/contracts/core/baseSchemas.ts";
import { Effect } from "effect";

import { makeProviderInitiatedTurnStart } from "../../providerInitiatedTurns.ts";
import type { ActivePiSession, PiEmitEvents, PiSyntheticEventFn } from "./Adapter.types.ts";
import type { PiRpcStdoutMessage } from "./RpcProcess.ts";
import { PROVIDER } from "./Adapter.types.ts";
import { clearPiAwaitingAcceptance, dropPiStaleBoundaries } from "./Adapter.stream.settled.ts";

/** Stdout messages that carry the parent agent's own output. */
function isPiParentOutput(session: ActivePiSession, message: PiRpcStdoutMessage) {
  switch (message.type) {
    case "message_update": {
      const event = message.assistantMessageEvent;
      return (
        session.currentAssistantMessageId !== undefined &&
        (event?.type === "text_delta" || event?.type === "thinking_delta") &&
        event.delta.length > 0
      );
    }
    case "message_end":
      return message.message.role === "assistant";
    case "tool_execution_start":
    case "tool_execution_update":
    case "tool_execution_end":
      return true;
    default:
      return false;
  }
}

export function isPiProviderInitiatedTurnActive(session: ActivePiSession) {
  const turnId = session.activeTurnId;
  return (
    turnId !== undefined &&
    session.turns.some((turn) => turn.id === turnId && turn.synthetic === true)
  );
}

/**
 * Open a provider-initiated turn when Pi's own run produces parent output with no active
 * turn. Output outside a run (`agentRunning` false) keeps today's behaviour, so a late event
 * can never open a turn that no `agent_end` / `agent_settled` would close.
 */
export const openPiProviderInitiatedTurn = Effect.fn("openPiProviderInitiatedTurn")(
  function* (deps: {
    readonly emit: PiEmitEvents;
    readonly session: ActivePiSession;
    readonly message: PiRpcStdoutMessage;
    readonly createdAt: string;
  }) {
    const { session } = deps;
    if (session.activeTurnId || !session.agentRunning || !isPiParentOutput(session, deps.message))
      return;
    const turnId = TurnId.make(`pi-turn-${randomUUID()}`);
    session.activeTurnId = turnId;
    session.lastPlanFingerprint = undefined;
    session.updatedAt = deps.createdAt;
    session.turns.push({ id: turnId, items: [], synthetic: true });
    yield* deps.emit([
      makeProviderInitiatedTurnStart({
        provider: PROVIDER,
        eventId: EventId.make(randomUUID()),
        createdAt: deps.createdAt,
        threadId: session.threadId,
        sessionEpoch: session.sessionEpoch,
        turnId,
        rawSource: "pi.rpc.event",
        providerRefs: { providerTurnId: turnId },
        payload: {
          ...(session.model ? { model: session.model } : {}),
          ...(session.thinkingLevel ? { effort: session.thinkingLevel } : {}),
        },
      }),
    ]);
  },
);

/**
 * Close an active provider-initiated turn as completed before a user send starts its own
 * turn, as Claude does. Returns whether a turn was closed.
 */
export const closePiProviderInitiatedTurn = Effect.fn("closePiProviderInitiatedTurn")(
  function* (deps: {
    readonly emit: PiEmitEvents;
    readonly makeSyntheticEvent: PiSyntheticEventFn;
    readonly session: ActivePiSession;
  }) {
    const { session } = deps;
    const turnId = session.activeTurnId;
    if (!turnId || !isPiProviderInitiatedTurnActive(session)) return false;
    session.activeTurnId = undefined;
    // Boundaries recorded so far belong to the closed turn, not to the user's next turn.
    session.completedTurnBoundary = undefined;
    session.pendingTurnEnd = undefined;
    session.missingAgentEndRecoveryToken = undefined;
    session.settlingTurnIds?.delete(turnId);
    yield* deps.emit([
      yield* deps.makeSyntheticEvent(
        session.threadId,
        session.sessionEpoch,
        "turn.completed",
        { state: "completed" },
        { turnId },
      ),
    ]);
    return true;
  },
);

/**
 * Pi accepts a steered prompt with its user `message_start`. Turn boundaries recorded before
 * that belong to Pi's own reply, so they are dropped from the user's turn.
 */
export function acceptPiSteeredTurn(session: ActivePiSession, message: PiRpcStdoutMessage) {
  if (
    session.awaitingAcceptanceTurnId === undefined ||
    message.type !== "message_start" ||
    message.message.role !== "user"
  )
    return;
  clearPiAwaitingAcceptance(session);
  dropPiStaleBoundaries(session);
}

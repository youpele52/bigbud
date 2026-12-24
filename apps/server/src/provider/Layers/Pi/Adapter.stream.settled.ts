import { Effect } from "effect";
import type { TurnId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { ProviderRuntimeEvent } from "@bigbud/contracts/orchestration/providerRuntime.ts";
import type { ActivePiSession, PiEmitEvents, PiSyntheticEventFn } from "./Adapter.types.ts";
import { refreshSessionState } from "./Adapter.session.helpers.ts";
import { isRecord, normalizeString } from "./Adapter.utils.ts";

interface SettlementDependencies {
  readonly emit: PiEmitEvents;
  readonly makeSyntheticEvent: PiSyntheticEventFn;
  readonly session: ActivePiSession;
}

export function clearPiAwaitingAcceptance(session: ActivePiSession) {
  delete session.awaitingAcceptanceTurnId;
  delete session.awaitingAcceptanceAcknowledged;
  delete session.ignoredRunEnd;
}

/** Boundaries recorded before Pi accepted a steered turn belong to Pi's own reply. */
export function dropPiStaleBoundaries(session: ActivePiSession) {
  session.completedTurnBoundary = undefined;
  session.pendingTurnEnd = undefined;
  session.missingAgentEndRecoveryToken = undefined;
}

/**
 * Stop awaiting a prompt that will never run. If the previous run's end event was ignored
 * meanwhile, that run is over. Returns whether it was.
 */
export function releasePiAwaitedTurn(session: ActivePiSession, turnId: TurnId) {
  if (session.awaitingAcceptanceTurnId !== turnId) return false;
  const runEnded = session.ignoredRunEnd === true;
  clearPiAwaitingAcceptance(session);
  if (!runEnded) return false;
  session.agentRunning = false;
  dropPiStaleBoundaries(session);
  return true;
}

/**
 * Settle locally when Pi has no work left, so no further end event can be relied on. Without
 * `aborted`, this only applies to a steered turn Pi never accepted.
 */
export const settlePiRunIfIdle: (
  deps: SettlementDependencies & { readonly aborted: boolean },
) => Effect.Effect<void> = Effect.fn("settlePiRunIfIdle")(function* (deps) {
  const { session } = deps;
  const awaited = session.awaitingAcceptanceTurnId;
  const state = yield* refreshSessionState(session).pipe(Effect.orElseSucceed(() => undefined));
  if (state?.isStreaming !== false || state.isCompacting || (state.pendingMessageCount ?? 0) > 0)
    return;
  if (!deps.aborted) {
    // Pi may have accepted the turn, or it may have settled, while the query was in flight.
    if (awaited === undefined || session.awaitingAcceptanceTurnId !== awaited) return;
    clearPiAwaitingAcceptance(session);
    dropPiStaleBoundaries(session);
  }
  yield* settlePiRun(deps);
});

/** Remember an ignored end event, and check Pi's state once it has answered the prompt. */
export const noteIgnoredPiRunEnd = Effect.fn("noteIgnoredPiRunEnd")(function* (
  deps: SettlementDependencies,
) {
  deps.session.ignoredRunEnd = true;
  if (!deps.session.awaitingAcceptanceAcknowledged) return;
  // Detached: stdout handling must not wait on a Pi RPC round trip.
  yield* settlePiRunIfIdle({ ...deps, aborted: false }).pipe(Effect.forkDetach);
});

/** A settled run includes all steering/follow-up work, not just its last low-level agent run. */
export const settlePiRun: (
  deps: SettlementDependencies & { readonly aborted: boolean },
) => Effect.Effect<void> = Effect.fn("settlePiRun")(function* (deps) {
  const session = deps.session;
  // Before Pi accepts a steered turn, this settlement is its own reply's. An abort still ends all.
  if (session.awaitingAcceptanceTurnId && !deps.aborted) return yield* noteIgnoredPiRunEnd(deps);
  clearPiAwaitingAcceptance(session);
  const ids = [
    ...new Set(
      [...(session.settlingTurnIds ?? []), session.activeTurnId, ...session.queuedTurnIds].filter(
        (id): id is TurnId => id !== undefined,
      ),
    ),
  ];
  if (!session.agentRunning && ids.length === 0) return;
  const message = session.completedTurnBoundary?.message.message;
  const stopReason = isRecord(message) ? normalizeString(message.stopReason) : undefined;
  const errorMessage = isRecord(message) ? normalizeString(message.errorMessage) : undefined;
  session.agentRunning = false;
  session.activeTurnId = undefined;
  session.queuedTurnIds.length = 0;
  session.pendingPromptTurnIds?.clear();
  session.pendingPromptQueueStarts?.clear();
  delete session.promptQueue;
  session.settlingTurnIds?.clear();
  session.completedTurnBoundary = undefined;
  session.pendingTurnEnd = undefined;
  session.missingAgentEndRecoveryToken = undefined;
  session.updatedAt = new Date().toISOString();
  const events = [];
  for (const turnId of ids) {
    events.push(
      yield* deps.makeSyntheticEvent(
        session.threadId,
        session.sessionEpoch,
        "turn.completed",
        {
          state:
            deps.aborted || stopReason === "aborted"
              ? "interrupted"
              : stopReason === "error"
                ? "failed"
                : "completed",
          ...(stopReason ? { stopReason } : {}),
          ...(errorMessage ? { errorMessage } : {}),
        },
        { turnId },
      ),
    );
  }
  events.push(
    yield* deps.makeSyntheticEvent(
      session.threadId,
      session.sessionEpoch,
      "session.state.changed",
      {
        state: "ready",
        reason: "agent_settled",
      },
    ),
  );
  yield* deps.emit(events);
});

/** Extension-handled prompts do not start a run and will never emit agent_settled. */
export const settleHandledPiPrompt = Effect.fn("settleHandledPiPrompt")(function* (
  deps: SettlementDependencies & { readonly turnId: TurnId },
) {
  const { session, turnId } = deps;
  session.pendingPromptTurnIds?.delete(turnId);
  session.pendingPromptQueueStarts?.delete(turnId);
  releasePiAwaitedTurn(session, turnId);
  if (session.activeTurnId !== turnId && !session.queuedTurnIds.includes(turnId)) return;
  if (session.activeTurnId === turnId) session.activeTurnId = undefined;
  const queued = session.queuedTurnIds.indexOf(turnId);
  if (queued !== -1) session.queuedTurnIds.splice(queued, 1);
  const events: ProviderRuntimeEvent[] = [
    yield* deps.makeSyntheticEvent(
      session.threadId,
      session.sessionEpoch,
      "turn.completed",
      {
        state: "completed",
        stopReason: "handled",
      },
      { turnId },
    ),
  ];
  if (!session.activeTurnId && !session.agentRunning) {
    events.push(
      yield* deps.makeSyntheticEvent(
        session.threadId,
        session.sessionEpoch,
        "session.state.changed",
        {
          state: "ready",
          reason: "prompt.handled",
        },
      ),
    );
  }
  yield* deps.emit(events);
});

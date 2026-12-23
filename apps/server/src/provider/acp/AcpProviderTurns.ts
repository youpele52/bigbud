/**
 * Turns an ACP agent starts on its own (plan Phase 4, step 7), shared by Devin and Antigravity.
 *
 * After a child reports back, the parent may keep working with no `session/prompt` pending.
 * ACP defines no start or end signal for that work, so the runtime marks root output that
 * arrives after the last prompt returned (`OutOfTurnActivity`), and this module:
 *
 * - opens one provider-initiated turn for it (`providerInitiatedTurns.ts`) when no turn runs;
 * - closes it as `completed` once the root has been quiet for `ACP_PROVIDER_TURN_QUIET` with no
 *   tool call running and no approval or question pending, or just before the next user prompt
 *   (it stays open while that send is prepared, without making the session busy);
 * - closes it as `cancelled` on Stop, and opens no other until the next prompt or until a
 *   subagent Stop did not cancel reports;
 * - completes the reply segment before the turn ends.
 *
 * Output that is late for a user turn carries no marker, so it never opens a second turn.
 *
 * @module AcpProviderTurns
 */
import { TurnId, type EventId } from "@bigbud/contracts/core/baseSchemas";
import type { ProviderKind } from "@bigbud/contracts/orchestration/orchestration.provider";
import type { ProviderRuntimeEvent } from "@bigbud/contracts/orchestration/providerRuntime.events.ts";
import { Clock, Deferred, Duration, Effect, Fiber, type Scope } from "effect";

import { makeProviderInitiatedTurnStart } from "../providerInitiatedTurns.ts";
import type { AcpParsedSessionEvent } from "./AcpRuntimeModel.ts";
import { settleIdleAcpTurn, type AcpTurnContext } from "./AcpTurnSettlement.ts";

/** Quiet time after the root's last own output before its provider-initiated turn ends. */
export const ACP_PROVIDER_TURN_QUIET: Duration.Input = "3 seconds";

export interface AcpProviderTurn {
  readonly turnId: TurnId;
  lastActivityAt: number;
  watcher?: Fiber.Fiber<void, never>;
  /** Set while the turn is being closed; other closers wait on it. */
  closing?: Deferred.Deferred<void>;
}

export interface AcpProviderTurnContext extends AcpTurnContext {
  readonly scope: Scope.Scope;
  readonly pendingApprovals: ReadonlyMap<string, object>;
  readonly pendingUserInputs: ReadonlyMap<string, object>;
}

export type AcpProviderTurnState = "completed" | "cancelled" | "interrupted" | "failed";

export interface AcpProviderTurnDeps {
  readonly provider: ProviderKind;
  readonly nowIso: Effect.Effect<string>;
  readonly makeEventStamp: () => Effect.Effect<{
    readonly eventId: EventId;
    readonly createdAt: string;
  }>;
  readonly offerRuntimeEvent: (event: ProviderRuntimeEvent) => Effect.Effect<void>;
  /** Defaults to `ACP_PROVIDER_TURN_QUIET`. */
  readonly quiet?: Duration.Input;
}

export function isAcpProviderTurnActive(ctx: AcpProviderTurnContext) {
  return ctx.providerTurn !== undefined && ctx.providerTurn.turnId === ctx.activeTurnId;
}

const closeTurn = Effect.fn("closeAcpProviderTurn")(function* (
  deps: AcpProviderTurnDeps,
  ctx: AcpProviderTurnContext,
  state: AcpProviderTurnState,
  fromWatcher: boolean,
) {
  const turn = ctx.providerTurn;
  if (!turn) return false;
  // Once started, a close finishes: an interrupted send or Stop must not leave the turn stuck.
  // Only waiting for another closer stays interruptible (it may be interrupting this watcher).
  return yield* Effect.uninterruptibleMask((restore) =>
    Effect.suspend(() => {
      if (turn.closing)
        return restore(Deferred.await(turn.closing)).pipe(Effect.as(false as boolean));
      const closing = Deferred.makeUnsafe<void>();
      turn.closing = closing;
      return finishTurn(deps, ctx, turn, state, fromWatcher).pipe(
        Effect.ensuring(Deferred.succeed(closing, undefined)),
      );
    }),
  );
});

const finishTurn = Effect.fn("finishAcpProviderTurn")(function* (
  deps: AcpProviderTurnDeps,
  ctx: AcpProviderTurnContext,
  turn: AcpProviderTurn,
  state: AcpProviderTurnState,
  fromWatcher: boolean,
) {
  if (!fromWatcher && turn.watcher) yield* Fiber.interrupt(turn.watcher);
  const settle = Effect.gen(function* () {
    const updatedAt = yield* deps.nowIso;
    const stamp = yield* deps.makeEventStamp();
    ctx.providerTurn = undefined;
    if (ctx.activeTurnId !== turn.turnId) return false;
    settleIdleAcpTurn(ctx, { updatedAt });
    yield* deps.offerRuntimeEvent({
      type: "turn.completed",
      ...stamp,
      sessionEpoch: ctx.sessionEpoch,
      provider: deps.provider,
      threadId: ctx.threadId,
      turnId: turn.turnId,
      payload: { state },
    });
    return true;
  });
  // The turn stays active while draining, so the drained events keep its ID. Output that
  // arrives meanwhile is handled after `settle`, so it never joins the closing turn.
  return yield* ctx.activeTurnId === turn.turnId && ctx.acp.rootWork
    ? ctx.acp.rootWork.endAssistantSegment(settle)
    : settle;
});

/** Ends an open provider-initiated turn (before a user prompt, or on Stop). */
export function closeAcpProviderTurn(
  deps: AcpProviderTurnDeps,
  ctx: AcpProviderTurnContext,
  state: AcpProviderTurnState,
) {
  return closeTurn(deps, ctx, state, false);
}

const watchQuiet = Effect.fn("watchAcpProviderTurnQuiet")(function* (
  deps: AcpProviderTurnDeps,
  ctx: AcpProviderTurnContext,
  turn: AcpProviderTurn,
) {
  const quietMs = Duration.toMillis(
    Duration.fromInputUnsafe(deps.quiet ?? ACP_PROVIDER_TURN_QUIET),
  );
  while (ctx.providerTurn === turn && !ctx.stopped) {
    const now = yield* Clock.currentTimeMillis;
    const due = turn.lastActivityAt + quietMs;
    if (now < due) {
      yield* Effect.sleep(Duration.millis(due - now));
      continue;
    }
    // A running tool call keeps the turn, and so does an open approval or question.
    const toolRunning = ctx.acp.rootWork ? yield* ctx.acp.rootWork.hasOpenToolCalls : false;
    if (ctx.providerTurn !== turn) return;
    if (toolRunning || ctx.pendingApprovals.size > 0 || ctx.pendingUserInputs.size > 0) {
      turn.lastActivityAt = now;
      continue;
    }
    yield* closeTurn(deps, ctx, "completed", true);
  }
});

/**
 * Records root output the agent produced on its own. Opens a provider-initiated turn when no
 * turn runs and returns the turn the output belongs to; `undefined` once the session stopped,
 * while a send hands over to the user's turn, or after Stop.
 */
export const noteAcpOutOfTurnActivity = Effect.fn("noteAcpOutOfTurnActivity")(function* (
  deps: AcpProviderTurnDeps,
  ctx: AcpProviderTurnContext,
) {
  const now = yield* Clock.currentTimeMillis;
  const stamp = yield* deps.makeEventStamp();
  // No yield from these checks until the turn is recorded.
  if (ctx.stopped) return undefined;
  if (ctx.activeTurnId !== undefined) {
    if (ctx.providerTurn?.turnId === ctx.activeTurnId) ctx.providerTurn.lastActivityAt = now;
    return ctx.activeTurnId;
  }
  if (ctx.providerTurnHolds || ctx.providerTurnsSuppressed) return undefined;
  const turnId = TurnId.make(crypto.randomUUID());
  const turn: AcpProviderTurn = { turnId, lastActivityAt: now };
  ctx.providerTurn = turn;
  ctx.activeTurnId = turnId;
  ctx.session = {
    ...ctx.session,
    status: "running",
    activeTurnId: turnId,
    updatedAt: stamp.createdAt,
  };
  yield* deps.offerRuntimeEvent(
    makeProviderInitiatedTurnStart({
      provider: deps.provider,
      eventId: stamp.eventId,
      createdAt: stamp.createdAt,
      threadId: ctx.threadId,
      sessionEpoch: ctx.sessionEpoch,
      turnId,
      rawSource: "acp.jsonrpc",
      payload: ctx.session.model ? { model: ctx.session.model } : {},
    }),
  );
  turn.watcher = yield* watchQuiet(deps, ctx, turn).pipe(Effect.forkIn(ctx.scope));
  return turnId;
});

/**
 * After Stop, a report from a subagent that Stop did not cancel is new work: the parent may
 * answer it on its own again.
 */
export function noteAcpSubagentReport(ctx: AcpTurnContext, event: AcpParsedSessionEvent) {
  if (event._tag !== "SubagentUpdated") return;
  if (ctx.cancelledSubagentIds?.has(event.subagent.sessionId)) return;
  ctx.providerTurnsSuppressed = false;
}

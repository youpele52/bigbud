/**
 * Shared ACP turn interrupt (Antigravity, Cursor and Devin).
 *
 * Pending approvals and questions are settled first, then `session/cancel` is sent (to each live
 * cancellable subagent first, when the runtime opted in to ACP subagents, then to the root) and
 * the call returns: the reactor needs the acknowledgement at once. With a `watchdog`, a fiber in the given
 * scope then waits for the prompt to settle and stops the session when it has not within the
 * bound; that bound is only qualified for Antigravity, so Cursor and Devin pass none.
 *
 * @module AcpTurnInterrupt
 */
import type { ProviderKind } from "@bigbud/contracts/orchestration/orchestration.provider";
import { Deferred, Duration, Effect, Option, type Scope } from "effect";

import type { AcpSubagentSnapshot } from "./AcpSubagents.ts";
import type { AcpTurnContext } from "./AcpTurnSettlement.ts";

export interface AcpTurnInterruptWatchdog<Ctx> {
  readonly timeout: Duration.Input;
  /** Runs the watchdog after the call has returned. */
  readonly scope: Scope.Scope;
  /** Must be safe against a session restarted meanwhile (run it under the thread lock). */
  readonly stopSession: (ctx: Ctx) => Effect.Effect<void>;
}

export function interruptAcpTurn<Ctx extends AcpTurnContext>(input: {
  readonly provider: ProviderKind;
  readonly ctx: Ctx;
  /** Resolves pending approvals and user-input requests in the provider's own shape. */
  readonly settlePending: (ctx: Ctx) => Effect.Effect<void>;
  readonly watchdog?: AcpTurnInterruptWatchdog<Ctx>;
  /** Live subagents Stop could not cancel (no `cancel` capability, or the send failed). */
  readonly onUnconfirmedSubagents?: (
    unconfirmed: ReadonlyArray<AcpSubagentSnapshot>,
  ) => Effect.Effect<void>;
}): Effect.Effect<void> {
  return Effect.gen(function* () {
    const { ctx, watchdog } = input;
    const promptSettled = ctx.promptSettled;
    if (promptSettled !== undefined) ctx.interruptRequested = true;
    // A Stop right after send can arrive before `session/prompt` is dispatched, when `cancel`
    // has nothing to cancel; `sendTurn` checks this flag just before dispatching.
    ctx.interruptPending = true;
    ctx.providerTurnsSuppressed = true;
    yield* input.settlePending(ctx);
    const subagents = ctx.acp.subagents;
    if (subagents?.enabled) {
      // Recorded first: a child reports its aborted work before its cancel is answered, and
      // that report must not count as new work. Earlier Stops' children stay recorded.
      const stopped = new Set([
        ...(ctx.cancelledSubagentIds ?? []),
        ...(yield* subagents.liveSessionIds),
      ]);
      ctx.cancelledSubagentIds = stopped;
      const { unconfirmed } = yield* subagents.cancelLive();
      for (const child of unconfirmed) stopped.delete(child.sessionId);
      if (unconfirmed.length > 0 && input.onUnconfirmedSubagents)
        yield* input.onUnconfirmedSubagents(unconfirmed);
    }
    yield* Effect.ignore(ctx.acp.cancel);
    if (promptSettled === undefined || watchdog === undefined) return;
    yield* Effect.gen(function* () {
      const settled = yield* Deferred.await(promptSettled).pipe(
        Effect.timeoutOption(watchdog.timeout),
      );
      if (Option.isSome(settled) || ctx.stopped) return;
      yield* Effect.logWarning("ACP agent did not settle after cancel; stopping the process", {
        provider: input.provider,
        threadId: ctx.threadId,
        timeoutMs: Duration.toMillis(Duration.fromInputUnsafe(watchdog.timeout)),
      });
      yield* watchdog.stopSession(ctx);
    }).pipe(Effect.forkIn(watchdog.scope));
  });
}

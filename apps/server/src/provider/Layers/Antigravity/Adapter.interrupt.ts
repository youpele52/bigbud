/**
 * Bounded Antigravity interrupt (plan Phase 3, adapter behaviour 8; qualification G10).
 *
 * The shared ACP interrupt (`acp/AcpTurnInterrupt.ts`) with Antigravity's settle watchdog: when
 * the prompt has not settled within the bound (10 s) after `session/cancel`, the process is
 * stopped and the next message takes the normal fresh-replay path (upstream
 * `restartRuntimeAfterInterrupt`). Live cancellable subagents are cancelled before the root, and
 * a turn agy started on its own ends as cancelled.
 *
 * @module AntigravityAdapter.interrupt
 */
import { Effect, type Duration, type Scope } from "effect";

import { closeAcpProviderTurn, type AcpProviderTurnDeps } from "../../acp/AcpProviderTurns.ts";
import { reportUnconfirmedAcpSubagents } from "../../acp/AcpSubagents.adapter.ts";
import { interruptAcpTurn } from "../../acp/AcpTurnInterrupt.ts";
import {
  settlePendingApprovalsAsCancelled,
  settlePendingUserInputsAsEmptyAnswers,
} from "../../acp/acpPendingRequests.ts";
import { PROVIDER, type AntigravitySessionContext } from "./Adapter.helpers.ts";

export const ANTIGRAVITY_INTERRUPT_SETTLE_TIMEOUT: Duration.Input = "10 seconds";

export function interruptAntigravityTurn(input: {
  readonly ctx: AntigravitySessionContext;
  /** Runs after the call has returned: must hold the adapter's thread lock. */
  readonly stopSessionInternal: (ctx: AntigravitySessionContext) => Effect.Effect<void>;
  /** Runs the settle watchdog after the call has returned. */
  readonly scope: Scope.Scope;
  readonly settleTimeout?: Duration.Input;
  /** Reports unconfirmed subagents and ends a turn agy started on its own. */
  readonly providerTurnDeps?: AcpProviderTurnDeps;
}): Effect.Effect<void> {
  const turnDeps = input.providerTurnDeps;
  return interruptAcpTurn({
    provider: PROVIDER,
    ctx: input.ctx,
    settlePending: (ctx) =>
      settlePendingApprovalsAsCancelled(ctx.pendingApprovals).pipe(
        // Empty answers reply `{action: "cancel"}` to agy's question.
        Effect.andThen(settlePendingUserInputsAsEmptyAnswers(ctx.pendingUserInputs)),
      ),
    watchdog: {
      timeout: input.settleTimeout ?? ANTIGRAVITY_INTERRUPT_SETTLE_TIMEOUT,
      scope: input.scope,
      stopSession: input.stopSessionInternal,
    },
    ...(turnDeps
      ? {
          onUnconfirmedSubagents: (unconfirmed) =>
            reportUnconfirmedAcpSubagents(turnDeps, input.ctx, unconfirmed),
        }
      : {}),
  }).pipe(
    Effect.andThen(turnDeps ? closeAcpProviderTurn(turnDeps, input.ctx, "cancelled") : Effect.void),
    Effect.asVoid,
  );
}

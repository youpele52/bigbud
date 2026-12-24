/**
 * The parts of `sendTurn` that keep a user turn and a provider-initiated turn apart, shared by
 * Cursor, Devin and Antigravity.
 *
 * A provider turn stays open (and may still open) while a send is prepared, so output arriving
 * then has a turn. It is closed only when the user's turn begins.
 *
 * @module AcpProviderTurns.send
 */
import type { TurnId } from "@bigbud/contracts/core/baseSchemas";
import type { ProviderKind } from "@bigbud/contracts/orchestration/orchestration.provider";
import { Effect } from "effect";

import { refusePendingInteractions } from "../pendingInteractionAdmission.ts";
import {
  closeAcpProviderTurn,
  isAcpProviderTurnActive,
  type AcpProviderTurnContext,
  type AcpProviderTurnDeps,
} from "./AcpProviderTurns.ts";
import { beginAcpTurn, refuseBusyAcpTurn, settleIdleAcpTurn } from "./AcpTurnSettlement.ts";

/** The refusal for a send while an approval or question is open, if any. */
export function refuseAcpPendingInteractions(provider: ProviderKind, ctx: AcpProviderTurnContext) {
  return refusePendingInteractions({
    provider,
    sessionEpoch: ctx.sessionEpoch,
    approvals: ctx.pendingApprovals,
    userInputs: ctx.pendingUserInputs,
  });
}

/** `refuseBusyAcpTurn` for a user send: a provider-initiated turn does not make it busy. */
export function refuseBusyAcpUserTurn(
  provider: ProviderKind,
  ctx: AcpProviderTurnContext,
  issue: string,
) {
  return Effect.suspend(() =>
    refuseBusyAcpTurn(
      provider,
      { activeTurnId: isAcpProviderTurnActive(ctx) ? undefined : ctx.activeTurnId },
      issue,
    ),
  );
}

/** `beginAcpTurn` for a user prompt, closing any provider turn immediately before it. */
export const beginAcpUserTurn = Effect.fn("beginAcpUserTurn")(
  function* (deps: AcpProviderTurnDeps, ctx: AcpProviderTurnContext, turnId: TurnId) {
    const updatedAt = yield* deps.nowIso;
    // No provider turn may open between closing the old one and starting the user's.
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => void (ctx.providerTurnHolds = (ctx.providerTurnHolds ?? 0) + 1)),
      () =>
        closeAcpProviderTurn(deps, ctx, "completed").pipe(
          Effect.andThen(beginAcpTurn(ctx, turnId, updatedAt)),
        ),
      () => Effect.sync(() => void (ctx.providerTurnHolds = (ctx.providerTurnHolds ?? 1) - 1)),
    );
  },
  // Interrupted before the caller could announce the turn: it must not stay running.
  (effect, _deps, ctx, turnId) =>
    effect.pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          if (ctx.activeTurnId === turnId) settleIdleAcpTurn(ctx);
        }),
      ),
    ),
);

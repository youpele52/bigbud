/**
 * Background settlement of one ACP prompt, shared by the Antigravity, Cursor and Devin adapters.
 *
 * `sendTurn` must return as soon as the turn has started: the orchestration reactor handles one
 * command per thread at a time and `ProviderService` holds a per-thread lease for the call, so a
 * `sendTurn` that waited for the whole prompt would keep Stop, approval answers and question
 * answers queued behind it until the turn ended. The prompt therefore runs here, in the adapter
 * scope, and publishes exactly one of `turn.completed` or `turn.aborted`.
 *
 * @module AcpTurnSettlement
 */
import type { EventId, ThreadId, TurnId } from "@bigbud/contracts/core/baseSchemas";
import type { ProviderKind } from "@bigbud/contracts/orchestration/orchestration.provider";
import type { ProviderSession } from "@bigbud/contracts/orchestration/provider.ts";
import type { ProviderRuntimeEvent } from "@bigbud/contracts/orchestration/providerRuntime.events.ts";
import type { RuntimeErrorClass } from "@bigbud/contracts/orchestration/providerRuntime.primitives.ts";
import { Deferred, Effect, Exit, type Fiber, type Scope } from "effect";
import type * as EffectAcpErrors from "effect-acp/errors";
import type { ContentBlock } from "effect-acp/schema";

import { ProviderAdapterValidationError, type ProviderAdapterError } from "../Errors.ts";
import type { AcpProviderTurn } from "./AcpProviderTurns.ts";
import type { AcpSessionRuntimeShape } from "./AcpSessionRuntime.ts";

export const ACP_TURN_STOPPED_REASON = "The session stopped before the prompt settled.";
export const ACP_TURN_INTERRUPTED_BEFORE_DISPATCH_REASON =
  "Interrupted before the prompt was sent.";

/** Mutable turn bookkeeping every background-settling ACP session context carries. */
export interface AcpTurnState {
  /** Background fiber settling the in-flight prompt. */
  turnFiber: Fiber.Fiber<void, never> | undefined;
  /** Settled when the in-flight prompt returns; an interrupt watchdog waits on it, bounded. */
  promptSettled: Deferred.Deferred<void> | undefined;
  interruptRequested: boolean;
  /** Stop seen before the prompt was dispatched; cleared when a send starts. */
  interruptPending: boolean;
  /** A turn the agent started on its own (`AcpProviderTurns.ts`); unset for other turns. */
  providerTurn?: AcpProviderTurn | undefined;
  /** Sends being prepared; no provider-initiated turn opens while above zero. */
  providerTurnHolds?: number;
  /** Set by Stop: trailing output opens no provider-initiated turn. */
  providerTurnsSuppressed?: boolean;
  /** Subagents the last Stop cancelled; their reports are not new work. */
  cancelledSubagentIds?: ReadonlySet<string>;
}

export const initialAcpTurnState = (): AcpTurnState => ({
  turnFiber: undefined,
  promptSettled: undefined,
  interruptRequested: false,
  interruptPending: false,
});

export interface AcpTurnContext extends AcpTurnState {
  readonly threadId: ThreadId;
  readonly sessionEpoch: number;
  session: ProviderSession;
  readonly acp: AcpSessionRuntimeShape;
  readonly turns: Array<{ id: TurnId; items: Array<unknown> }>;
  activeTurnId: TurnId | undefined;
  stopped: boolean;
}

export interface AcpTurnSettlementDeps {
  readonly provider: ProviderKind;
  readonly nowIso: Effect.Effect<string>;
  readonly makeEventStamp: () => Effect.Effect<{
    readonly eventId: EventId;
    readonly createdAt: string;
  }>;
  readonly offerRuntimeEvent: (event: ProviderRuntimeEvent) => Effect.Effect<void>;
  /** Outlives the `sendTurn` call: the prompt settles here after it has returned. */
  readonly turnScope: Scope.Scope;
  readonly mapPromptError: (
    threadId: ThreadId,
    error: EffectAcpErrors.AcpError,
  ) => ProviderAdapterError;
  /** Runs on a prompt failure before the terminal event (Antigravity's sign-in report). */
  readonly onPromptFailure?: (error: ProviderAdapterError) => Effect.Effect<void>;
  /** When set, `stopReason: "refusal"` is a failed turn with this message; else it completes. */
  readonly refusalDetail?: string;
  /** When set, a prompt failure after an interrupt is `turn.aborted` with this reason. */
  readonly interruptedAbortReason?: string;
}

export interface AcpTurnInput<Ctx extends AcpTurnContext> {
  readonly ctx: Ctx;
  readonly turnId: TurnId;
  readonly promptParts: ReadonlyArray<ContentBlock>;
  readonly promptSettled: Deferred.Deferred<void>;
  /** Written to the session only when the turn succeeds. */
  readonly model: string | undefined;
}

export function settleIdleAcpTurn(
  ctx: AcpTurnContext,
  next?: { readonly updatedAt?: string; readonly model?: string | undefined },
) {
  ctx.activeTurnId = undefined;
  ctx.session = {
    ...ctx.session,
    status: "ready",
    activeTurnId: undefined,
    ...(next?.updatedAt !== undefined ? { updatedAt: next.updatedAt } : {}),
    ...(next?.model !== undefined ? { model: next.model } : {}),
  };
}

/** Refuses a second `sendTurn` while one is running: these adapters cannot steer. */
export function refuseBusyAcpTurn(
  provider: ProviderKind,
  ctx: Pick<AcpTurnContext, "activeTurnId">,
  issue: string,
): Effect.Effect<void, ProviderAdapterValidationError> {
  return ctx.activeTurnId === undefined
    ? Effect.void
    : Effect.fail(
        new ProviderAdapterValidationError({
          provider,
          operation: "sendTurn",
          issue,
          failureClass: "busy",
        }),
      );
}

/** Marks the turn running. Call right before `turn.started`; returns the settle signal. */
export const beginAcpTurn = Effect.fn("beginAcpTurn")(function* (
  ctx: AcpTurnContext,
  turnId: TurnId,
  updatedAt: string,
) {
  const promptSettled = yield* Deferred.make<void>();
  ctx.interruptRequested = false;
  // A Stop that arrived while this send was being prepared still applies.
  if (!ctx.interruptPending) ctx.providerTurnsSuppressed = false;
  ctx.promptSettled = promptSettled;
  ctx.activeTurnId = turnId;
  ctx.session = { ...ctx.session, status: "running", activeTurnId: turnId, updatedAt };
  return promptSettled;
});

/** The closest runtime error class for an adapter failure; `provider_error` when unclassified. */
export function acpRuntimeErrorClass(error: ProviderAdapterError): RuntimeErrorClass {
  switch (error.failureClass) {
    case "auth-or-quota":
      return "permission_error";
    case "invalid-request":
      return "validation_error";
    case "session-dead":
    case "unsafe-to-replay":
    case "provider-unavailable":
      return "transport_error";
    default:
      return "provider_error";
  }
}

function failureMessage(error: ProviderAdapterError): string {
  return error._tag === "ProviderAdapterRequestError" ? error.detail : error.message;
}

/** Ends a started turn whose prompt was never dispatched with one `turn.aborted`. */
export const abortUndispatchedAcpTurn = Effect.fn("abortUndispatchedAcpTurn")(function* (
  deps: Pick<AcpTurnSettlementDeps, "provider" | "nowIso" | "makeEventStamp" | "offerRuntimeEvent">,
  input: Pick<AcpTurnInput<AcpTurnContext>, "ctx" | "turnId" | "promptSettled"> & {
    readonly reason: string;
  },
) {
  const { ctx, promptSettled } = input;
  yield* Deferred.succeed(promptSettled, undefined);
  settleIdleAcpTurn(ctx, { updatedAt: yield* deps.nowIso });
  if (ctx.promptSettled === promptSettled) ctx.promptSettled = undefined;
  yield* deps.offerRuntimeEvent({
    type: "turn.aborted",
    ...(yield* deps.makeEventStamp()),
    sessionEpoch: ctx.sessionEpoch,
    provider: deps.provider,
    threadId: ctx.threadId,
    turnId: input.turnId,
    payload: { reason: input.reason },
  });
});

/**
 * Runs the prompt and publishes its single terminal event. Only the prompt itself is
 * interruptible, so an interrupted fiber (session stop, adapter shutdown) still ends the turn.
 */
export function settleAcpPrompt<Ctx extends AcpTurnContext>(
  deps: Omit<AcpTurnSettlementDeps, "turnScope">,
  input: AcpTurnInput<Ctx>,
): Effect.Effect<void> {
  return Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const { ctx, turnId, promptSettled } = input;
      const base = {
        sessionEpoch: ctx.sessionEpoch,
        provider: deps.provider,
        turnId,
        threadId: ctx.threadId,
      } as const;
      const exit = yield* restore(
        ctx.acp.prompt({ prompt: [...input.promptParts] }).pipe(
          Effect.mapError((error) => deps.mapPromptError(ctx.threadId, error)),
          Effect.tapError((error) => deps.onPromptFailure?.(error) ?? Effect.void),
          Effect.result,
        ),
      ).pipe(Effect.exit);
      yield* Deferred.succeed(promptSettled, undefined);
      if (ctx.promptSettled === promptSettled) ctx.promptSettled = undefined;
      const updatedAt = yield* deps.nowIso;

      const abort = Effect.fn("abortAcpTurn")(function* (reason: string) {
        settleIdleAcpTurn(ctx, { updatedAt });
        yield* deps.offerRuntimeEvent({
          type: "turn.aborted",
          ...(yield* deps.makeEventStamp()),
          ...base,
          payload: { reason },
        });
      });
      const fail = Effect.fn("failAcpTurn")(function* (
        message: string,
        errorClass: RuntimeErrorClass,
      ) {
        settleIdleAcpTurn(ctx, { updatedAt });
        yield* deps.offerRuntimeEvent({
          type: "runtime.error",
          ...(yield* deps.makeEventStamp()),
          ...base,
          payload: { message, class: errorClass },
        });
        yield* deps.offerRuntimeEvent({
          type: "turn.completed",
          ...(yield* deps.makeEventStamp()),
          ...base,
          payload: { state: "failed", errorMessage: message },
        });
      });

      // The fiber was interrupted (or died) while the prompt was in flight.
      if (!Exit.isSuccess(exit)) return yield* abort(ACP_TURN_STOPPED_REASON);
      const outcome = exit.value;
      if (outcome._tag === "Failure") {
        // An interrupt watchdog recycled the process: the turn was aborted, not failed.
        if (ctx.interruptRequested && deps.interruptedAbortReason !== undefined)
          return yield* abort(deps.interruptedAbortReason);
        // A deliberate session stop mid-turn is not a provider failure.
        if (ctx.stopped) return yield* abort(ACP_TURN_STOPPED_REASON);
        return yield* fail(failureMessage(outcome.failure), acpRuntimeErrorClass(outcome.failure));
      }

      const result = outcome.success;
      ctx.turns.push({ id: turnId, items: [{ prompt: input.promptParts, result }] });
      if (result.stopReason === "refusal" && deps.refusalDetail !== undefined)
        return yield* fail(deps.refusalDetail, "provider_error");
      settleIdleAcpTurn(ctx, { updatedAt, model: input.model });
      yield* deps.offerRuntimeEvent({
        type: "turn.completed",
        ...(yield* deps.makeEventStamp()),
        ...base,
        payload: {
          state: result.stopReason === "cancelled" ? "cancelled" : "completed",
          stopReason: result.stopReason ?? null,
        },
      });
    }),
  );
}

/**
 * Last step of `sendTurn`, after `turn.started`: forks the prompt into the adapter scope, or
 * ends the turn at once when Stop arrived before dispatch (`session/cancel` had nothing to stop).
 */
export const dispatchAcpPrompt = Effect.fn("dispatchAcpPrompt")(function* <
  Ctx extends AcpTurnContext,
>(deps: AcpTurnSettlementDeps, input: AcpTurnInput<Ctx>) {
  if (input.ctx.interruptPending) {
    return yield* abortUndispatchedAcpTurn(deps, {
      ...input,
      reason: ACP_TURN_INTERRUPTED_BEFORE_DISPATCH_REASON,
    });
  }
  // The prompt settles in the background so Stop and answers can reach the session meanwhile.
  input.ctx.turnFiber = yield* settleAcpPrompt(deps, input).pipe(Effect.forkIn(deps.turnScope));
});

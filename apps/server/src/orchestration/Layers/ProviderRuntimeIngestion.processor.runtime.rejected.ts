/**
 * Handling for lifecycle events refused by the provider lifecycle guard.
 *
 * @module ProviderRuntimeIngestion.processor.runtime.rejected
 */
import type { OrchestrationThread, ProviderRuntimeEvent, ProviderSession } from "@bigbud/contracts";
import { Effect, Option } from "effect";

import { sameId, toTurnId } from "./ProviderRuntimeIngestion.helpers.ts";
import type { resolveProviderLifecycleGuard } from "./ProviderRuntimeIngestion.lifecycle.ts";
import type { RuntimeProcessorServices } from "./ProviderRuntimeIngestion.processor.ts";
import { buildThreadReconciliationCommand } from "./ProviderRuntimeIngestion.reconcile.ts";

type RejectionReason = ReturnType<typeof resolveProviderLifecycleGuard>["rejectionReason"];

/**
 * True for the completion of a turn that ran, never settled, and has since been replaced by a
 * successor (a user send closing a provider-initiated turn). It may be settled and finalized,
 * but must not change the session.
 */
const isSupersededTurnCompletion = Effect.fn("isSupersededTurnCompletion")(function* (input: {
  readonly event: ProviderRuntimeEvent;
  readonly thread: OrchestrationThread;
  readonly liveSession: ProviderSession | undefined;
  readonly rejectionReason: RejectionReason;
  readonly services: RuntimeProcessorServices;
}) {
  const { event, thread, liveSession } = input;
  const turnId = toTurnId(event.turnId);
  if (event.type !== "turn.completed" || !turnId || input.rejectionReason !== "turn-mismatch") {
    return false;
  }
  if ((event.sessionEpoch ?? 0) !== (thread.session?.sessionEpoch ?? 0)) return false;
  const successorTurnId = liveSession?.activeTurnId ?? thread.session?.activeTurnId;
  if (successorTurnId == null || sameId(successorTurnId, turnId)) return false;
  const turn = yield* input.services.projectionTurnRepository.getByTurnId({
    threadId: thread.id,
    turnId,
  });
  return Option.isSome(turn) && turn.value.terminalOutcome == null;
});

/** Reconciles the thread with the live session; returns whether the turn still needs settling. */
export const handleRejectedLifecycleEvent = Effect.fn("handleRejectedLifecycleEvent")(
  function* (input: {
    readonly event: ProviderRuntimeEvent;
    readonly thread: OrchestrationThread;
    readonly liveSession: ProviderSession | undefined;
    readonly rejectionReason: NonNullable<RejectionReason>;
    readonly services: RuntimeProcessorServices;
  }) {
    const { event, thread, liveSession, rejectionReason } = input;
    const activeTurnId = thread.session?.activeTurnId ?? null;
    const superseded = yield* isSupersededTurnCompletion(input);
    const reconciliation = buildThreadReconciliationCommand({
      thread,
      liveSession,
      occurredAt: event.createdAt,
    });
    yield* Effect.logWarning("provider lifecycle event rejected and thread was reconciled", {
      eventId: event.eventId,
      eventType: event.type,
      eventProvider: event.provider,
      liveProvider: liveSession?.provider ?? null,
      projectedActiveTurnId: activeTurnId,
      eventTurnId: toTurnId(event.turnId) ?? null,
      liveActiveTurnId: liveSession?.activeTurnId ?? null,
      queuedPromptIds: (thread.queuedPrompts ?? []).map((prompt) => prompt.id),
      queuedPromptCount: thread.queuedPrompts?.length ?? 0,
      rejectionReason,
      supersededTurnSettled: superseded,
    });
    const liveSessionSettledAfterProjection =
      liveSession !== undefined &&
      liveSession.activeTurnId == null &&
      activeTurnId !== null &&
      liveSession.updatedAt > (thread.session?.updatedAt ?? "");
    if (
      reconciliation &&
      (activeTurnId === null ||
        liveSessionSettledAfterProjection ||
        liveSession?.activeTurnId != null)
    ) {
      yield* input.services.orchestrationEngine.dispatch(reconciliation).pipe(Effect.asVoid);
    }
    return superseded;
  },
);

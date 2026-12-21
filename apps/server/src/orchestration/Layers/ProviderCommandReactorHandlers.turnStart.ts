import type { PendingInteractionGate } from "@bigbud/contracts/orchestration/orchestration.pendingInteractionGate.ts";
import { isRoutableProviderSelection } from "../../provider/providerSelectionCompatibility.ts";
import {
  CommandId,
  EventId,
  type MessageId,
  type OrchestrationMessage,
  type ThreadId,
} from "@bigbud/contracts";
import type {
  TurnStartFailureClass,
  TurnStartRemoteTargetFailure,
} from "@bigbud/contracts/orchestration/orchestration.turnFailure.ts";
import { Cause, Effect, Schema } from "effect";

import { ProviderAdapterValidationError, ProviderValidationError } from "../../provider/Errors.ts";
import type { ProviderServiceShape } from "../../provider/Services/ProviderService.ts";
import { OrchestrationCommandInvariantError, type OrchestrationDispatchError } from "../Errors.ts";
import {
  type OrchestrationEngineShape,
  getOrchestrationThread,
} from "../Services/OrchestrationEngine.ts";
import { formatProviderServiceCauseDetail } from "./ProviderCommandReactorHelpers.ts";
import { buildThreadReconciliationCommand } from "./ProviderRuntimeIngestion.reconcile.ts";
import { classifyTurnStartFailure } from "./ProviderTurnFailureClassification.ts";
import { describeRemoteTargetTurnStartFailure } from "./ProviderTurnFailureClassification.remoteTarget.ts";

type TurnStartRequestedEvent = Extract<
  import("@bigbud/contracts").OrchestrationEvent,
  { type: "thread.turn-start-requested" }
>;

type RecordTurnStartFailure = (input: {
  readonly threadId: ThreadId;
  readonly context: "provider-turn-start";
  readonly detail: string;
  readonly failureClass: TurnStartFailureClass;
  readonly createdAt: string;
  readonly messageId?: MessageId;
  readonly activityId?: EventId;
  readonly remoteTarget?: TurnStartRemoteTargetFailure;
}) => Effect.Effect<void, OrchestrationDispatchError>;

type RequestAutomaticFork = (input: {
  readonly sourceThreadId: ThreadId;
  readonly failureEventId: EventId;
  readonly pendingMessageId: MessageId;
  readonly createdAt: string;
}) => Effect.Effect<void>;

function canQueueTurnStart(input: {
  readonly event: TurnStartRequestedEvent;
  readonly message: OrchestrationMessage;
}): boolean {
  return input.message.text.trim().length > 0 || (input.message.attachments?.length ?? 0) > 0;
}

function queueTurnStart(input: {
  readonly orchestrationEngine: OrchestrationEngineShape;
  readonly pendingInteractionGate?: PendingInteractionGate;
  readonly event: TurnStartRequestedEvent;
  readonly message: OrchestrationMessage;
}): Effect.Effect<{ sequence: number }, OrchestrationDispatchError> {
  const { event, message, orchestrationEngine } = input;
  if (event.payload.modelSelection && !isRoutableProviderSelection(event.payload.modelSelection))
    return Effect.fail(
      new OrchestrationCommandInvariantError({
        commandType: "thread.message.submit",
        detail: "This historical provider cannot accept queued prompts.",
      }),
    );
  return orchestrationEngine.dispatch({
    type: "thread.message.submit",
    commandId: CommandId.make(`server:provider-turn-start-queued:${event.eventId}`),
    threadId: event.payload.threadId,
    message: {
      messageId: message.id,
      text: message.text.trim(),
      ...(message.attachments?.length ? { attachments: message.attachments } : {}),
      ...(message.replyTo?.messageId !== undefined
        ? { replyToMessageId: message.replyTo.messageId }
        : event.payload.replyTo?.messageId !== undefined
          ? { replyToMessageId: event.payload.replyTo.messageId }
          : {}),
    },
    ...(event.payload.modelSelection !== undefined
      ? { modelSelection: event.payload.modelSelection }
      : {}),
    ...(event.payload.titleSeed !== undefined ? { titleSeed: event.payload.titleSeed } : {}),
    ...(event.payload.providerModeSelection
      ? { providerModeSelection: event.payload.providerModeSelection }
      : {}),
    runtimeMode: event.payload.runtimeMode,
    interactionMode: event.payload.interactionMode,
    ...(event.payload.bootstrapSourceThreadId !== undefined
      ? { bootstrapSourceThreadId: event.payload.bootstrapSourceThreadId }
      : {}),
    ...(event.payload.sourceProposedPlan !== undefined
      ? { sourceProposedPlan: event.payload.sourceProposedPlan }
      : {}),
    ...(event.payload.nextTurnWorkspace !== undefined
      ? { nextTurnWorkspace: event.payload.nextTurnWorkspace }
      : {}),
    // Keep provenance: a merged flush labels a prompt without segments as user-typed.
    ...(message.originSegments ? { originSegments: message.originSegments } : {}),
    // The message is already in the transcript; the flush redelivers it under the same ID.
    redeliverSentMessage: true,
    expectedStartSequence: event.sequence,
    ...(input.pendingInteractionGate
      ? { pendingInteractionGate: input.pendingInteractionGate }
      : {}),
    delivery: "queue",
    createdAt: event.payload.createdAt,
  });
}

/**
 * The projection still says `starting` after a busy refusal. When the provider reports the turn
 * that refused us, mark the thread running so its settlement flushes the re-queued message.
 * If it finished during parking, restore readiness and let the normal queue policy decide.
 */
const reconcileParkedStart = Effect.fn("reconcileParkedStart")(function* (input: {
  readonly messageId: MessageId;
  readonly orchestrationEngine: OrchestrationEngineShape;
  readonly providerService: Pick<ProviderServiceShape, "listSessions">;
  readonly threadId: ThreadId;
  readonly blockedByLiveTurn: boolean;
}) {
  const liveSession = (yield* input.providerService.listSessions()).find(
    (session) => session.threadId === input.threadId,
  );
  if (!liveSession?.activeTurnId && !input.blockedByLiveTurn && liveSession?.status !== "ready")
    return;
  const thread = yield* getOrchestrationThread(input.orchestrationEngine, input.threadId);
  if (
    !thread ||
    thread.pendingTurnStart != null ||
    !thread.queuedPrompts?.some((prompt) => prompt.id === input.messageId && prompt.alreadySent)
  )
    return;
  if (
    liveSession &&
    (liveSession.provider !== thread.session?.providerName ||
      (liveSession.sessionEpoch !== undefined &&
        liveSession.sessionEpoch !== (thread.session.sessionEpoch ?? 0)))
  )
    return;
  // The blocking turn can finish between refusal and durable parking. Reconcile idle too
  // so a finish that raced the park cannot leave the new message stranded in 'starting'.
  if (input.blockedByLiveTurn && thread.session?.status !== "starting") return;
  const reconciliation = buildThreadReconciliationCommand({
    thread,
    liveSession,
    occurredAt: new Date().toISOString(),
  });
  if (reconciliation?.type !== "thread.session.set") return;
  yield* input.orchestrationEngine.dispatch(reconciliation);
});

export function makeHandleTurnStartFailure(input: {
  readonly orchestrationEngine: OrchestrationEngineShape;
  readonly providerService?: Pick<ProviderServiceShape, "listSessions">;
  readonly recordTurnStartFailure: RecordTurnStartFailure;
  readonly requestAutomaticFork?: RequestAutomaticFork;
}) {
  return (failure: {
    readonly event: TurnStartRequestedEvent;
    readonly message: OrchestrationMessage;
    readonly cause: Cause.Cause<unknown>;
  }) => {
    const detail = formatProviderServiceCauseDetail(failure.cause);
    const failureClass = classifyTurnStartFailure(failure.cause);
    const [reason] = failure.cause.reasons;
    const error =
      failure.cause.reasons.length === 1 && reason && Cause.isFailReason(reason)
        ? reason.error
        : undefined;
    const pendingInteractionGate =
      Schema.is(ProviderAdapterValidationError)(error) &&
      error.operation === "sendTurn" &&
      error.turnStartRefusal?.gate.provider === error.provider
        ? error.turnStartRefusal?.gate
        : undefined;
    const remoteTarget = describeRemoteTargetTurnStartFailure(failure.cause);
    // Never requeue based on provider error text: it may have arrived after submission.
    const blockedByLiveTurn =
      Schema.is(ProviderValidationError)(error) && error.blockedByLiveTurn === true;
    if (
      (pendingInteractionGate === undefined && !blockedByLiveTurn) ||
      !canQueueTurnStart({ event: failure.event, message: failure.message })
    ) {
      const threadId = failure.event.payload.threadId;
      const activityId = EventId.make(`turn-start-failed:${failure.event.eventId}`);
      const recorded = input.recordTurnStartFailure({
        threadId,
        context: "provider-turn-start",
        detail,
        failureClass,
        createdAt: failure.event.payload.createdAt,
        messageId: failure.message.id,
        activityId,
        ...(remoteTarget !== undefined ? { remoteTarget } : {}),
      });
      // Bounded in-place recovery already ran; still session-dead means it cannot resume (D16).
      const requestAutomaticFork = input.requestAutomaticFork;
      if (failureClass !== "session-dead" || requestAutomaticFork === undefined) return recorded;
      return recorded.pipe(
        Effect.andThen(
          requestAutomaticFork({
            sourceThreadId: threadId,
            failureEventId: activityId,
            pendingMessageId: failure.message.id,
            createdAt: new Date().toISOString(),
          }),
        ),
      );
    }

    return queueTurnStart({
      orchestrationEngine: input.orchestrationEngine,
      event: failure.event,
      message: failure.message,
      ...(pendingInteractionGate ? { pendingInteractionGate } : {}),
    }).pipe(
      Effect.tap(() =>
        Effect.logWarning(
          "provider refused before accepting the turn; queued the follow-up prompt",
          {
            threadId: failure.event.payload.threadId,
            messageId: failure.message.id,
            eventId: failure.event.eventId,
            detail,
          },
        ),
      ),
      Effect.catchCause((queueCause) =>
        input
          .recordTurnStartFailure({
            threadId: failure.event.payload.threadId,
            context: "provider-turn-start",
            detail: `${detail} Failed to queue the follow-up prompt: ${formatProviderServiceCauseDetail(queueCause)}`,
            failureClass,
            createdAt: failure.event.payload.createdAt,
            messageId: failure.message.id,
          })
          .pipe(Effect.as(false)),
      ),
      Effect.flatMap((queued) =>
        queued === false || input.providerService === undefined
          ? Effect.void
          : reconcileParkedStart({
              messageId: failure.message.id,
              orchestrationEngine: input.orchestrationEngine,
              providerService: input.providerService,
              threadId: failure.event.payload.threadId,
              blockedByLiveTurn,
            }).pipe(
              Effect.catchCause((syncCause) =>
                Effect.logWarning("failed to sync the busy provider turn after queueing", {
                  threadId: failure.event.payload.threadId,
                  cause: Cause.pretty(syncCause),
                }),
              ),
            ),
      ),
      Effect.asVoid,
    );
  };
}

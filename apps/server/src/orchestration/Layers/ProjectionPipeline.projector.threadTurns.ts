import { isPeerObservation, matchesPeerObservation } from "../PeerObservation.logic.ts";
/**
 * ThreadTurns projector — handles turn lifecycle and checkpoint events.
 *
 * @module ProjectionPipeline.projector.threadTurns
 */
import { type OrchestrationEvent } from "@bigbud/contracts";
import { Effect, Option } from "effect";

import { deriveTurnRequestUsage } from "../../persistence/ProjectionTurnRequestUsage.ts";
import {
  ORCHESTRATION_PROJECTOR_NAMES,
  type AttachmentSideEffects,
} from "./ProjectionPipeline.helpers.ts";
import { type ProjectorDefinition, type ProjectorDeps } from "./ProjectionPipeline.projectors.ts";

export function makeThreadTurnsProjector(
  deps: Pick<ProjectorDeps, "projectionTurnRepository">,
): ProjectorDefinition {
  const { projectionTurnRepository } = deps;

  const apply = Effect.fn("applyThreadTurnsProjection")(function* (
    event: OrchestrationEvent,
    _attachmentSideEffects: AttachmentSideEffects,
  ) {
    switch (event.type) {
      case "thread.deleted":
        yield* projectionTurnRepository.deleteByThreadId({
          threadId: event.payload.threadId,
        });
        return;

      case "thread.turn-start-requested": {
        // A request without `usageAttribution` (written before migration 133, or a forked first
        // turn) is attributed by the same rule migration 157 used to backfill older turns, so
        // replaying those requests reproduces the backfilled rows.
        yield* projectionTurnRepository.replacePendingTurnStart({
          ...(event.payload.usageAttribution
            ? { usageAttribution: event.payload.usageAttribution }
            : { storedUsage: deriveTurnRequestUsage(event.payload) }),
          threadId: event.payload.threadId,
          messageId: event.payload.messageId,
          sourceProposedPlanThreadId: event.payload.sourceProposedPlan?.threadId ?? null,
          sourceProposedPlanId: event.payload.sourceProposedPlan?.planId ?? null,
          requestedAt: event.payload.createdAt,
        });
        return;
      }

      case "thread.prompt-queued": {
        // A pre-dispatch refusal parks the same message. Do not bind its pending row to the
        // previous live turn when the reactor restores the running session.
        const { threadId, prompt } = event.payload;
        if (prompt.alreadySent) {
          const pending = yield* projectionTurnRepository.getPendingTurnStartByThreadId({
            threadId,
          });
          if (Option.isSome(pending) && pending.value.messageId === prompt.id) {
            yield* projectionTurnRepository.deletePendingTurnStartByThreadId({ threadId });
          }
        }
        return;
      }

      case "thread.turn-start-failed": {
        const { messageId } = event.payload;
        if (messageId !== undefined) {
          yield* projectionTurnRepository.failTurnStart({
            ...event.payload,
            messageId,
            createdAt: event.payload.unboundRequestAt ?? event.payload.createdAt,
          });
        }
        return;
      }

      case "thread.session-set": {
        const turnId = event.payload.session.activeTurnId;
        if (turnId === null || event.payload.session.status !== "running") {
          return;
        }

        const existingTurn = yield* projectionTurnRepository.getByTurnId({
          threadId: event.payload.threadId,
          turnId,
        });
        const pendingTurnStart = yield* projectionTurnRepository.getPendingTurnStartByThreadId({
          threadId: event.payload.threadId,
        });
        // The pending start's raw columns, so partial recovered attribution is inherited too.
        const pendingUsage = Option.isSome(pendingTurnStart)
          ? pendingTurnStart.value.storedUsage
          : undefined;
        if (Option.isSome(existingTurn)) {
          const nextState =
            existingTurn.value.terminalOutcome != null ? existingTurn.value.state : "running";
          yield* projectionTurnRepository.upsertByTurnId({
            ...existingTurn.value,
            usageAttribution:
              existingTurn.value.usageAttribution ??
              (Option.isSome(pendingTurnStart) ? pendingTurnStart.value.usageAttribution : null),
            ...(existingTurn.value.usageAttribution == null && pendingUsage !== undefined
              ? { storedUsage: pendingUsage }
              : {}),
            state: nextState,
            pendingMessageId:
              existingTurn.value.pendingMessageId ??
              (Option.isSome(pendingTurnStart) ? pendingTurnStart.value.messageId : null),
            sourceProposedPlanThreadId:
              existingTurn.value.sourceProposedPlanThreadId ??
              (Option.isSome(pendingTurnStart)
                ? pendingTurnStart.value.sourceProposedPlanThreadId
                : null),
            sourceProposedPlanId:
              existingTurn.value.sourceProposedPlanId ??
              (Option.isSome(pendingTurnStart)
                ? pendingTurnStart.value.sourceProposedPlanId
                : null),
            startedAt:
              existingTurn.value.startedAt ??
              (Option.isSome(pendingTurnStart)
                ? pendingTurnStart.value.requestedAt
                : event.occurredAt),
            requestedAt:
              existingTurn.value.pendingMessageId === null && Option.isSome(pendingTurnStart)
                ? pendingTurnStart.value.requestedAt
                : existingTurn.value.requestedAt,
          });
        } else {
          yield* projectionTurnRepository.upsertByTurnId({
            turnId,
            usageAttribution: Option.isSome(pendingTurnStart)
              ? pendingTurnStart.value.usageAttribution
              : null,
            ...(pendingUsage !== undefined ? { storedUsage: pendingUsage } : {}),
            threadId: event.payload.threadId,
            pendingMessageId: Option.isSome(pendingTurnStart)
              ? pendingTurnStart.value.messageId
              : null,
            sourceProposedPlanThreadId: Option.isSome(pendingTurnStart)
              ? pendingTurnStart.value.sourceProposedPlanThreadId
              : null,
            sourceProposedPlanId: Option.isSome(pendingTurnStart)
              ? pendingTurnStart.value.sourceProposedPlanId
              : null,
            assistantMessageId: null,
            state: "running",
            requestedAt: Option.isSome(pendingTurnStart)
              ? pendingTurnStart.value.requestedAt
              : event.occurredAt,
            startedAt: Option.isSome(pendingTurnStart)
              ? pendingTurnStart.value.requestedAt
              : event.occurredAt,
            completedAt: null,
            checkpointTurnCount: null,
            checkpointRef: null,
            checkpointStatus: null,
            checkpointFiles: [],
          });
        }

        yield* projectionTurnRepository.deletePendingTurnStartByThreadId({
          threadId: event.payload.threadId,
        });
        return;
      }

      case "thread.message-sent": {
        if (isPeerObservation(event)) {
          const { threadId } = event.payload;
          const pending = yield* projectionTurnRepository.getPendingTurnStartByThreadId({
            threadId,
          });
          if (Option.isSome(pending) && matchesPeerObservation(event, pending.value))
            yield* projectionTurnRepository.deletePendingTurnStartByThreadId({ threadId });
          return;
        }
        if (event.payload.turnId === null || event.payload.role !== "assistant") {
          return;
        }
        const existingTurn = yield* projectionTurnRepository.getByTurnId({
          threadId: event.payload.threadId,
          turnId: event.payload.turnId,
        });
        if (Option.isSome(existingTurn)) {
          yield* projectionTurnRepository.upsertByTurnId({
            ...existingTurn.value,
            assistantMessageId: event.payload.messageId,
            startedAt: existingTurn.value.startedAt ?? event.payload.createdAt,
            requestedAt: existingTurn.value.requestedAt ?? event.payload.createdAt,
          });
          return;
        }
        yield* projectionTurnRepository.upsertByTurnId({
          turnId: event.payload.turnId,
          threadId: event.payload.threadId,
          pendingMessageId: null,
          sourceProposedPlanThreadId: null,
          sourceProposedPlanId: null,
          assistantMessageId: event.payload.messageId,
          state: "running",
          requestedAt: event.payload.createdAt,
          startedAt: event.payload.createdAt,
          completedAt: null,
          checkpointTurnCount: null,
          checkpointRef: null,
          checkpointStatus: null,
          checkpointFiles: [],
        });
        return;
      }

      case "thread.turn-settled": {
        const existing = yield* projectionTurnRepository.getByTurnId(event.payload);
        if (Option.isSome(existing) && existing.value.terminalOutcome != null) return;
        yield* projectionTurnRepository.upsertByTurnId({
          threadId: event.payload.threadId,
          turnId: event.payload.turnId,
          pendingMessageId: null,
          sourceProposedPlanThreadId: null,
          sourceProposedPlanId: null,
          assistantMessageId: null,
          requestedAt: event.occurredAt,
          startedAt: event.occurredAt,
          checkpointTurnCount: null,
          checkpointRef: null,
          checkpointStatus: null,
          checkpointFiles: [],
          ...(Option.isSome(existing) ? existing.value : {}),
          terminalOutcome: event.payload.outcome,
          state:
            event.payload.outcome === "completed"
              ? "completed"
              : event.payload.outcome === "failed"
                ? "error"
                : "interrupted",
          completedAt: event.payload.completedAt,
        });
        return;
      }

      case "thread.turn-interrupt-requested": {
        if (event.payload.turnId === undefined) {
          return;
        }
        const existingTurn = yield* projectionTurnRepository.getByTurnId({
          threadId: event.payload.threadId,
          turnId: event.payload.turnId,
        });
        if (Option.isSome(existingTurn)) {
          if (existingTurn.value.terminalOutcome != null) return;
          yield* projectionTurnRepository.upsertByTurnId({
            ...existingTurn.value,
            state: "interrupted",
            completedAt: existingTurn.value.completedAt ?? event.payload.createdAt,
            startedAt: existingTurn.value.startedAt ?? event.payload.createdAt,
            requestedAt: existingTurn.value.requestedAt ?? event.payload.createdAt,
          });
          return;
        }
        yield* projectionTurnRepository.upsertByTurnId({
          turnId: event.payload.turnId,
          threadId: event.payload.threadId,
          pendingMessageId: null,
          sourceProposedPlanThreadId: null,
          sourceProposedPlanId: null,
          assistantMessageId: null,
          state: "interrupted",
          requestedAt: event.payload.createdAt,
          startedAt: event.payload.createdAt,
          completedAt: event.payload.createdAt,
          checkpointTurnCount: null,
          checkpointRef: null,
          checkpointStatus: null,
          checkpointFiles: [],
        });
        return;
      }

      case "thread.turn-diff-completed": {
        const existingTurn = yield* projectionTurnRepository.getByTurnId({
          threadId: event.payload.threadId,
          turnId: event.payload.turnId,
        });
        const nextState = "running";
        yield* projectionTurnRepository.clearCheckpointTurnConflict({
          threadId: event.payload.threadId,
          turnId: event.payload.turnId,
          checkpointTurnCount: event.payload.checkpointTurnCount,
        });

        if (Option.isSome(existingTurn)) {
          yield* projectionTurnRepository.upsertByTurnId({
            ...existingTurn.value,
            assistantMessageId: event.payload.assistantMessageId,
            checkpointCompletedAt: event.payload.completedAt,
            checkpointTurnCount: event.payload.checkpointTurnCount,
            checkpointRef: event.payload.checkpointRef,
            checkpointStatus: event.payload.status,
            checkpointFiles: event.payload.files,
            startedAt: existingTurn.value.startedAt ?? event.payload.completedAt,
            requestedAt: existingTurn.value.requestedAt ?? event.payload.completedAt,
          });
          return;
        }
        yield* projectionTurnRepository.upsertByTurnId({
          turnId: event.payload.turnId,
          threadId: event.payload.threadId,
          pendingMessageId: null,
          sourceProposedPlanThreadId: null,
          sourceProposedPlanId: null,
          assistantMessageId: event.payload.assistantMessageId,
          state: nextState,
          requestedAt: event.payload.completedAt,
          startedAt: event.payload.completedAt,
          completedAt: null,
          checkpointCompletedAt: event.payload.completedAt,
          checkpointTurnCount: event.payload.checkpointTurnCount,
          checkpointRef: event.payload.checkpointRef,
          checkpointStatus: event.payload.status,
          checkpointFiles: event.payload.files,
        });
        return;
      }

      case "thread.reverted": {
        const existingTurns = yield* projectionTurnRepository.listByThreadId({
          threadId: event.payload.threadId,
        });
        const keptTurns = existingTurns.filter(
          (turn) =>
            turn.turnId !== null &&
            turn.checkpointTurnCount !== null &&
            turn.checkpointTurnCount <= event.payload.turnCount,
        );
        yield* projectionTurnRepository.deleteByThreadId({
          threadId: event.payload.threadId,
        });
        // Listed turns carry `storedUsage`, so kept turns are reinserted with exactly the usage
        // attribution they had, including attribution backfilled by migration 157.
        yield* Effect.forEach(
          keptTurns,
          (turn) =>
            turn.turnId === null
              ? Effect.void
              : projectionTurnRepository.upsertByTurnId({
                  ...turn,
                  turnId: turn.turnId,
                }),
          { concurrency: 1 },
        ).pipe(Effect.asVoid);
        return;
      }

      default:
        return;
    }
  });

  return { name: ORCHESTRATION_PROJECTOR_NAMES.threadTurns, apply };
}

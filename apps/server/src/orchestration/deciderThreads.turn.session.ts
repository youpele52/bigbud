import type {
  OrchestrationCommand,
  OrchestrationEvent,
  OrchestrationReadModel,
  OrchestrationSession,
  OrchestrationThreadActivity,
} from "@bigbud/contracts";
import { Effect } from "effect";

import { OrchestrationCommandInvariantError } from "./Errors.ts";
import { hasPendingInteractionGate } from "./PendingInteractionGate.logic.ts";
import { queueDecisionError } from "./QueuedPromptDecision.logic.ts";
import { requireThread } from "./commandInvariants.ts";
import { withEventBase } from "./deciderHelpers.ts";
import { requireThreadReadyForMutation } from "./deciderThreads.turn.start.ts";
import {
  compatibleQueuedPrefix,
  exactQueuedPrefix,
  terminalTurnControlStates,
} from "./QueuedPromptPolicy.logic.ts";

type ThreadSessionCommand = Extract<
  OrchestrationCommand,
  | { type: "thread.turn.interrupt" }
  | { type: "thread.turn.steer" }
  | { type: "thread.approval.respond" }
  | { type: "thread.user-input.respond" }
  | { type: "thread.session.stop" }
  | { type: "thread.session.set" }
  | { type: "thread.turn.start.failed" }
  | { type: "thread.turn-control.set" }
>;

/**
 * Session `updatedAt` is operational metadata. Provider lifecycle polling can
 * report the same state repeatedly with a fresh timestamp, but those reports
 * do not represent a new canonical state transition.
 */
function hasSameCanonicalSessionState(
  current: OrchestrationSession,
  next: OrchestrationSession,
): boolean {
  return (
    current.threadId === next.threadId &&
    current.status === next.status &&
    current.providerName === next.providerName &&
    current.runtimeMode === next.runtimeMode &&
    current.activeTurnId === next.activeTurnId &&
    Boolean(current.retainedFamily) === Boolean(next.retainedFamily) &&
    (current.sessionEpoch ?? 0) === (next.sessionEpoch ?? 0) &&
    (current.reason ?? null) === (next.reason ?? null) &&
    current.lastError === next.lastError
  );
}

/** True only on positive evidence: the latest lifecycle activity for the request resolved it. */
function isApprovalRequestResolved(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  requestId: string,
): boolean {
  const latest = activities.findLast(
    (activity) =>
      (activity.kind === "approval.requested" || activity.kind === "approval.resolved") &&
      typeof activity.payload === "object" &&
      activity.payload !== null &&
      (activity.payload as { readonly requestId?: unknown }).requestId === requestId,
  );
  return latest?.kind === "approval.resolved";
}

export const decideThreadSessionCommand = Effect.fn("decideThreadSessionCommand")(
  function* (input: {
    readonly command: ThreadSessionCommand;
    readonly readModel: OrchestrationReadModel;
  }): Effect.fn.Return<
    Omit<OrchestrationEvent, "sequence"> | ReadonlyArray<Omit<OrchestrationEvent, "sequence">>,
    OrchestrationCommandInvariantError
  > {
    const { command, readModel } = input;
    const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
    switch (command.type) {
      case "thread.turn.interrupt":
        yield* requireThreadReadyForMutation({ thread, command });
        if (
          command.sessionEpoch !== undefined &&
          command.sessionEpoch !== (thread.session?.sessionEpoch ?? 0)
        ) {
          return [];
        }
        if (
          thread.pendingInterruptFlushIntent ||
          (thread.pendingTurnControlOperation &&
            !terminalTurnControlStates.has(thread.pendingTurnControlOperation.state))
        ) {
          return [];
        }
        if (
          command.queuedPromptIdsAfterSettlement !== undefined &&
          hasPendingInteractionGate(thread)
        )
          return yield* queueDecisionError("queue_waiting_for_user");
        const interruptPrefix =
          command.queuedPromptIdsAfterSettlement === undefined
            ? undefined
            : compatibleQueuedPrefix(
                exactQueuedPrefix(thread, command.queuedPromptIdsAfterSettlement),
              );
        if (interruptPrefix !== undefined) {
          if (interruptPrefix.length === 0) {
            return yield* new OrchestrationCommandInvariantError({
              commandType: command.type,
              detail: "Queued prompts changed before Send now could be applied.",
            });
          }
        }
        return {
          ...withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt: command.createdAt,
            commandId: command.commandId,
          }),
          type: "thread.turn-interrupt-requested",
          payload: {
            threadId: command.threadId,
            ...(command.turnId !== undefined ? { turnId: command.turnId } : {}),
            ...(command.queuedPromptIdsAfterSettlement !== undefined
              ? {
                  pendingFlushIntent: {
                    intentId: command.commandId,
                    ...(command.turnId !== undefined ? { requestedTurnId: command.turnId } : {}),
                    queuedPromptIds: interruptPrefix!.map((prompt) => prompt.id),
                    requestedAt: command.createdAt,
                  },
                }
              : {}),
            ...(command.queuedPromptIdsAfterSettlement !== undefined
              ? {
                  operation: {
                    operationId: command.commandId,
                    action: "interrupt-and-continue" as const,
                    reservedPromptIds: interruptPrefix!.map((prompt) => prompt.id),
                    sessionEpoch: thread.session?.sessionEpoch ?? 0,
                    expectedTurnId: command.turnId ?? thread.session?.activeTurnId ?? null,
                    strategy: "interrupt-continue" as const,
                    state: "requested" as const,
                    requestedAt: command.createdAt,
                    updatedAt: command.createdAt,
                  },
                }
              : {}),
            createdAt: command.createdAt,
          },
        };
      case "thread.turn.steer":
        yield* requireThreadReadyForMutation({ thread, command });
        if (hasPendingInteractionGate(thread))
          return yield* queueDecisionError("queue_waiting_for_user");
        if (
          command.sessionEpoch !== undefined &&
          command.sessionEpoch !== (thread.session?.sessionEpoch ?? 0)
        ) {
          return [];
        }
        if (
          thread.pendingInterruptFlushIntent ||
          (thread.pendingTurnControlOperation &&
            !terminalTurnControlStates.has(thread.pendingTurnControlOperation.state))
        ) {
          return [];
        }
        if (!thread.session?.activeTurnId || thread.session.activeTurnId !== command.turnId) {
          return [];
        }
        const steerPrefix = compatibleQueuedPrefix(
          exactQueuedPrefix(thread, command.queuedPromptIds),
        );
        if (steerPrefix.length === 0) {
          return [];
        }
        return {
          ...withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt: command.createdAt,
            commandId: command.commandId,
          }),
          type: "thread.turn-steer-requested",
          payload: {
            threadId: command.threadId,
            turnId: command.turnId,
            queuedPromptIds: steerPrefix.map((prompt) => prompt.id),
            operation: {
              operationId: command.commandId,
              action: "steer",
              reservedPromptIds: steerPrefix.map((prompt) => prompt.id),
              sessionEpoch: thread.session?.sessionEpoch ?? 0,
              expectedTurnId: command.turnId ?? null,
              strategy: "pending-selection",
              state: "requested",
              requestedAt: command.createdAt,
              updatedAt: command.createdAt,
            },
            createdAt: command.createdAt,
          },
        };
      case "thread.approval.respond":
        yield* requireThreadReadyForMutation({ thread, command });
        // Another client may already have answered; a second answer must not reach the provider.
        if (isApprovalRequestResolved(thread.activities, command.requestId)) {
          return yield* new OrchestrationCommandInvariantError({
            commandType: command.type,
            detail: `Approval request ${command.requestId} was already resolved.`,
          });
        }
        return {
          ...withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt: command.createdAt,
            commandId: command.commandId,
            metadata: { requestId: command.requestId },
          }),
          type: "thread.approval-response-requested",
          payload: {
            threadId: command.threadId,
            requestId: command.requestId,
            decision: command.decision,
            createdAt: command.createdAt,
          },
        };
      case "thread.user-input.respond":
        yield* requireThreadReadyForMutation({ thread, command });
        return {
          ...withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt: command.createdAt,
            commandId: command.commandId,
            metadata: { requestId: command.requestId },
          }),
          type: "thread.user-input-response-requested",
          payload: {
            threadId: command.threadId,
            requestId: command.requestId,
            answers: command.answers,
            createdAt: command.createdAt,
          },
        };
      case "thread.session.stop":
        yield* requireThreadReadyForMutation({ thread, command });
        if (
          command.sessionEpoch !== undefined &&
          command.sessionEpoch !== (thread.session?.sessionEpoch ?? 0)
        ) {
          return [];
        }
        return {
          ...withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt: command.createdAt,
            commandId: command.commandId,
          }),
          type: "thread.session-stop-requested",
          payload: {
            threadId: command.threadId,
            operation: {
              operationId: command.commandId,
              action: "stop",
              reservedPromptIds: [],
              sessionEpoch: thread.session?.sessionEpoch ?? 0,
              expectedTurnId: thread.session?.activeTurnId ?? null,
              strategy: "stop-session",
              state: "requested",
              requestedAt: command.createdAt,
              updatedAt: command.createdAt,
            },
            createdAt: command.createdAt,
          },
        };
      case "thread.session.set":
        if (
          command.expectedUnboundSession &&
          (thread.session?.status !== command.expectedUnboundSession.status ||
            thread.session.updatedAt !== command.expectedUnboundSession.updatedAt ||
            thread.session.activeTurnId != null ||
            thread.pendingTurnStart != null)
        )
          return [];
        if (
          command.expectedActiveTurnId !== undefined &&
          thread.session?.activeTurnId !== command.expectedActiveTurnId
        ) {
          return [];
        }
        if (
          command.expectedSessionEpoch !== undefined &&
          (thread.session?.sessionEpoch ?? 0) !== command.expectedSessionEpoch
        ) {
          return [];
        }
        if (command.session.status !== "stopped" || thread.deletedAt !== null) {
          yield* requireThreadReadyForMutation({ thread, command });
        }
        const nextSession: OrchestrationSession = {
          ...command.session,
          sessionEpoch: command.advanceSessionEpoch
            ? (thread.session?.sessionEpoch ?? 0) + 1
            : (thread.session?.sessionEpoch ?? 0),
        };
        if (thread.session && hasSameCanonicalSessionState(thread.session, nextSession)) {
          return [];
        }
        return {
          ...withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt: command.createdAt,
            commandId: command.commandId,
            metadata: {},
          }),
          type: "thread.session-set",
          payload: {
            threadId: command.threadId,
            session: nextSession,
          },
        };
      case "thread.turn-control.set":
        if (
          command.expectedOperationId !== undefined &&
          thread.pendingTurnControlOperation?.operationId !== command.expectedOperationId
        ) {
          return [];
        }
        if (
          command.operation.sessionEpoch !== (thread.session?.sessionEpoch ?? 0) &&
          command.operation.state !== "superseded" &&
          command.operation.state !== "completed"
        )
          return [];
        return {
          ...withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt: command.createdAt,
            commandId: command.commandId,
          }),
          type: "thread.turn-control-set",
          payload: { threadId: command.threadId, operation: command.operation },
        };
      case "thread.turn.start.failed":
        if (
          command.expectedStartSequence !== undefined &&
          thread.pendingTurnStart?.requestedSequence !== command.expectedStartSequence
        )
          return [];
        if (
          command.messageId &&
          thread.pendingTurnStart &&
          thread.pendingTurnStart.messageId !== command.messageId
        )
          return [];
        yield* requireThreadReadyForMutation({ thread, command });
        return {
          ...withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt: command.createdAt,
            commandId: command.commandId,
          }),
          type: "thread.turn-start-failed",
          payload: {
            threadId: command.threadId,
            context: command.context,
            detail: command.detail,
            ...(thread.pendingTurnStart && command.messageId === thread.pendingTurnStart.messageId
              ? { unboundRequestAt: thread.pendingTurnStart.requestedAt }
              : {}),
            ...(command.failureClass !== undefined ? { failureClass: command.failureClass } : {}),
            ...(command.messageId !== undefined ? { messageId: command.messageId } : {}),
            createdAt: command.createdAt,
          },
        };
    }
  },
);

import { Schema } from "effect";
import { TurnStartFailureClass } from "./orchestration.turnFailure";
import { ThreadRecoverySetCommand } from "./orchestration.recovery";
import { ThreadBranchCopyAppendCommand } from "./orchestration.branchCopy";
import {
  ThreadOrganizationIdleCommand,
  ThreadOrganizationReactCommand,
  ThreadOrganizationSnoozeExpireCommand,
} from "./orchestration.organization";
import {
  CheckpointRef,
  CommandId,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  ProjectId,
  RuntimeTaskId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnId,
} from "../core/baseSchemas";
import {
  OrchestrationCheckpointFile,
  OrchestrationCheckpointStatus,
  OrchestrationProposedPlan,
  OrchestrationSession,
  OrchestrationTask,
  OrchestrationTaskFreshness,
  OrchestrationTaskSource,
  OrchestrationThreadActivity,
  OrchestrationTurnControlOperation,
} from "./orchestration.thread";
import {
  ThreadDelegationModelChoiceExpireCommand,
  ThreadDelegationModelChoiceHoldCommand,
} from "./orchestration.delegationModelChoice";

import { ThreadTurnSettleCommand } from "./orchestration.turnSettled";
import {
  ThreadDeletionFailureReason,
  ThreadDeletionInitiator,
} from "./orchestration.events.thread";

const ThreadDeletionMode = Schema.Literals(["single", "subtree"]);

const ProjectDeleteFinalizeCommand = Schema.Struct({
  type: Schema.Literal("project.delete.finalize"),
  commandId: CommandId,
  projectId: ProjectId,
  createdAt: IsoDateTime,
});

const ProjectDeleteAbortCommand = Schema.Struct({
  type: Schema.Literal("project.delete.abort"),
  commandId: CommandId,
  projectId: ProjectId,
  createdAt: IsoDateTime,
});

const ThreadDeleteFinalizeCommand = Schema.Struct({
  type: Schema.Literal("thread.delete.finalize"),
  commandId: CommandId,
  threadId: ThreadId,
  threadIds: Schema.optional(Schema.Array(ThreadId)),
  mode: Schema.optional(ThreadDeletionMode),
  origin: Schema.optional(Schema.Literal("project-cascade")),
  createdAt: IsoDateTime,
});

const ThreadDeleteAbortCommand = Schema.Struct({
  type: Schema.Literal("thread.delete.abort"),
  commandId: CommandId,
  threadId: ThreadId,
  mode: Schema.optional(ThreadDeletionMode),
  reason: Schema.optional(ThreadDeletionFailureReason),
  initiator: Schema.optional(ThreadDeletionInitiator),
  createdAt: IsoDateTime,
});

const ThreadRetentionDeleteCommand = Schema.Struct({
  type: Schema.Literal("thread.retention-delete"),
  commandId: CommandId,
  threadId: ThreadId,
  runId: TrimmedNonEmptyString,
  selectionMode: Schema.optional(Schema.Literals(["legacy-subtree", "per-thread"])),
  expectedLastActivityAt: IsoDateTime,
  cutoffAt: IsoDateTime,
  createdAt: IsoDateTime,
});

const ThreadPinMigrateCommand = Schema.Struct({
  type: Schema.Literal("thread.pin.migrate"),
  commandId: CommandId,
  threadId: ThreadId,
  pinnedAt: IsoDateTime,
});

const ThreadSessionSetCommand = Schema.Struct({
  type: Schema.Literal("thread.session.set"),
  commandId: CommandId,
  threadId: ThreadId,
  session: OrchestrationSession,
  expectedActiveTurnId: Schema.optional(TurnId),
  /** Reconciliation of a failed or parked start must never replace a more recent request. */
  expectedUnboundSession: Schema.optional(
    Schema.Struct({
      status: Schema.Literals(["error", "starting"]),
      updatedAt: IsoDateTime,
    }),
  ),
  expectedSessionEpoch: Schema.optional(NonNegativeInt),
  advanceSessionEpoch: Schema.optional(Schema.Boolean),
  createdAt: IsoDateTime,
});

const ThreadQueuedPromptFlushCancelCommand = Schema.Struct({
  type: Schema.Literal("thread.queued-prompt.flush-cancel"),
  commandId: CommandId,
  threadId: ThreadId,
  intentId: CommandId,
  createdAt: IsoDateTime,
});

const ThreadTurnControlSetCommand = Schema.Struct({
  type: Schema.Literal("thread.turn-control.set"),
  commandId: CommandId,
  threadId: ThreadId,
  operation: OrchestrationTurnControlOperation,
  expectedOperationId: Schema.optional(CommandId),
  createdAt: IsoDateTime,
});

const ThreadTurnStartFailedCommand = Schema.Struct({
  type: Schema.Literal("thread.turn.start.failed"),
  commandId: CommandId,
  threadId: ThreadId,
  context: Schema.Literals(["message-validation", "provider-session-start", "provider-turn-start"]),
  detail: TrimmedNonEmptyString.check(Schema.isMaxLength(2_000)),
  failureClass: Schema.optional(TurnStartFailureClass),
  expectedStartSequence: Schema.optional(NonNegativeInt),
  messageId: Schema.optional(MessageId),
  createdAt: IsoDateTime,
});

const ThreadMessageAssistantDeltaCommand = Schema.Struct({
  type: Schema.Literal("thread.message.assistant.delta"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  delta: Schema.String,
  turnId: Schema.optional(TurnId),
  createdAt: IsoDateTime,
});

const ThreadMessageAssistantReplaceCommand = Schema.Struct({
  type: Schema.Literal("thread.message.assistant.replace"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  text: Schema.String,
  turnId: Schema.optional(TurnId),
  createdAt: IsoDateTime,
});

const ThreadMessageAssistantCompleteCommand = Schema.Struct({
  type: Schema.Literal("thread.message.assistant.complete"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  text: Schema.optional(Schema.String),
  turnId: Schema.optional(TurnId),
  createdAt: IsoDateTime,
});

const ThreadProposedPlanUpsertCommand = Schema.Struct({
  type: Schema.Literal("thread.proposed-plan.upsert"),
  commandId: CommandId,
  threadId: ThreadId,
  proposedPlan: OrchestrationProposedPlan,
  createdAt: IsoDateTime,
});

const ThreadTurnDiffCompleteCommand = Schema.Struct({
  type: Schema.Literal("thread.turn.diff.complete"),
  commandId: CommandId,
  threadId: ThreadId,
  turnId: TurnId,
  completedAt: IsoDateTime,
  checkpointRef: CheckpointRef,
  status: OrchestrationCheckpointStatus,
  files: Schema.Array(OrchestrationCheckpointFile),
  assistantMessageId: Schema.optional(MessageId),
  checkpointTurnCount: NonNegativeInt,
  createdAt: IsoDateTime,
});

const ThreadActivityAppendCommand = Schema.Struct({
  type: Schema.Literal("thread.activity.append"),
  commandId: CommandId,
  threadId: ThreadId,
  activity: OrchestrationThreadActivity,
  createdAt: IsoDateTime,
});

const ThreadTaskUpsertCommand = Schema.Struct({
  type: Schema.Literal("thread.task.upsert"),
  commandId: CommandId,
  threadId: ThreadId,
  task: OrchestrationTask,
  createdAt: IsoDateTime,
});

const ThreadTaskRemoveCommand = Schema.Struct({
  type: Schema.Literal("thread.task.remove"),
  commandId: CommandId,
  threadId: ThreadId,
  taskId: RuntimeTaskId,
  source: OrchestrationTaskSource,
  freshness: OrchestrationTaskFreshness,
  replacement: Schema.optional(Schema.Literals(["snapshot", "explicit"])),
  createdAt: IsoDateTime,
});

const ThreadRevertCompleteCommand = Schema.Struct({
  type: Schema.Literal("thread.revert.complete"),
  commandId: CommandId,
  threadId: ThreadId,
  turnCount: NonNegativeInt,
  createdAt: IsoDateTime,
});

export const InternalOrchestrationCommand = Schema.Union([
  ThreadTurnSettleCommand,
  ProjectDeleteFinalizeCommand,
  ProjectDeleteAbortCommand,
  ThreadDeleteFinalizeCommand,
  ThreadDeleteAbortCommand,
  ThreadRetentionDeleteCommand,
  ThreadPinMigrateCommand,
  ThreadSessionSetCommand,
  ThreadQueuedPromptFlushCancelCommand,
  ThreadTurnControlSetCommand,
  ThreadTurnStartFailedCommand,
  ThreadMessageAssistantDeltaCommand,
  ThreadMessageAssistantReplaceCommand,
  ThreadMessageAssistantCompleteCommand,
  ThreadProposedPlanUpsertCommand,
  ThreadTurnDiffCompleteCommand,
  ThreadActivityAppendCommand,
  ThreadTaskUpsertCommand,
  ThreadTaskRemoveCommand,
  ThreadRevertCompleteCommand,
  ThreadDelegationModelChoiceHoldCommand,
  ThreadDelegationModelChoiceExpireCommand,
  ThreadRecoverySetCommand,
  ThreadOrganizationSnoozeExpireCommand,
  ThreadOrganizationIdleCommand,
  ThreadOrganizationReactCommand,
  ThreadBranchCopyAppendCommand,
]);
export type InternalOrchestrationCommand = typeof InternalOrchestrationCommand.Type;

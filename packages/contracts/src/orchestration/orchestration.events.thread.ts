import { Effect, Schema } from "effect";
import { UsageAttribution } from "./providerRuntime.usage";
import {
  ApprovalRequestId,
  CommandId,
  CheckpointRef,
  ExecutionTargetId,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  ProjectId,
  RuntimeTaskId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnId,
} from "../core/baseSchemas";
import { ThreadAccessSource } from "./orchestration.access";
import { ChatAttachment } from "./orchestration.attachments";
import { TurnStartFailureClass } from "./orchestration.turnFailure";
import { ThreadForkOrigin } from "./orchestration.fork";
import { MessageOriginSegment } from "./orchestration.messageOrigin";
import { NextTurnWorkspace } from "../workspace/nextTurnWorkspace";
import { ProviderModeSelection } from "./orchestration.providerModes";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  HistoricalModelSelection,
  ProviderApprovalDecision,
  ProviderInteractionMode,
  ProviderUserInputAnswers,
  RuntimeMode,
} from "./orchestration.provider";
import {
  ElevatorSummary,
  OrchestrationCheckpointFile,
  OrchestrationCheckpointStatus,
  OrchestrationMessageReply,
  OrchestrationMessageRole,
  OrchestrationPendingInterruptFlushIntent,
  OrchestrationProposedPlan,
  OrchestrationQueuedPrompt,
  OrchestrationSession,
  OrchestrationTask,
  OrchestrationTaskFreshness,
  OrchestrationTaskSource,
  OrchestrationThreadPurpose,
  OrchestrationTurnControlOperation,
  OrchestrationThreadActivity,
  ParentThreadReference,
  SourceProposedPlanReference,
} from "./orchestration.thread";

export const ThreadCreatedPayload = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  purpose: Schema.optional(OrchestrationThreadPurpose),
  providerRuntimeExecutionTargetId: Schema.optional(ExecutionTargetId),
  workspaceExecutionTargetId: Schema.optional(ExecutionTargetId),
  executionTargetId: Schema.optional(ExecutionTargetId),
  modelSelection: HistoricalModelSelection,
  runtimeMode: RuntimeMode.pipe(
    Schema.withDecodingDefault(Effect.sync(() => DEFAULT_RUNTIME_MODE)),
  ),
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.sync(() => DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  providerModeSelection: Schema.optional(ProviderModeSelection),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  parentThread: Schema.optional(ParentThreadReference),
  /** Present only on server-side forks; older events decode without it. */
  forkOrigin: Schema.optional(ThreadForkOrigin),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadPromptQueuedPayload = Schema.Struct({
  threadId: ThreadId,
  prompt: OrchestrationQueuedPrompt,
  // Recorded at decision time so idempotent callers can report the original
  // position even after later queue mutations.
  queuePosition: Schema.optional(NonNegativeInt),
});
export const ThreadQueuedPromptRemovedPayload = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
});
export const ThreadQueuedPromptsFlushedPayload = Schema.Struct({
  threadId: ThreadId,
  messageIds: Schema.Array(MessageId),
});
export const ThreadQueuedPromptFlushCancelledPayload = Schema.Struct({
  threadId: ThreadId,
  intentId: CommandId,
});

export const ThreadDeletedPayload = Schema.Struct({
  threadId: ThreadId,
  threadIds: Schema.optional(Schema.Array(ThreadId)),
  origin: Schema.optional(Schema.Literal("project-cascade")),
  deletedAt: IsoDateTime,
});

export const ThreadDeletionRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  mode: Schema.optional(Schema.Literals(["single", "subtree"])),
  origin: Schema.optional(Schema.Literal("project-cascade")),
  deletingAt: IsoDateTime,
});

/** Why a deletion was undone, in user-facing words; bounded like the failure activity detail. */
export const ThreadDeletionFailureReason = TrimmedNonEmptyString.check(Schema.isMaxLength(1_000));

export const ThreadDeletionInitiator = Schema.Literal("retention");

export const ThreadDeletionFailedPayload = Schema.Struct({
  threadId: ThreadId,
  /** Absent on events recorded before deletions carried their reason. */
  reason: Schema.optional(ThreadDeletionFailureReason),
  /** Set when background thread retention, not a person, requested the deletion. */
  initiator: Schema.optional(ThreadDeletionInitiator),
  updatedAt: IsoDateTime,
});

export const ThreadArchivedPayload = Schema.Struct({
  threadId: ThreadId,
  archivedAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadUnarchivedPayload = Schema.Struct({
  threadId: ThreadId,
  updatedAt: IsoDateTime,
});

export const ThreadPinnedPayload = Schema.Struct({
  threadId: ThreadId,
  pinnedAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadUnpinnedPayload = Schema.Struct({
  threadId: ThreadId,
  updatedAt: IsoDateTime,
});

export const ThreadMetaUpdatedPayload = Schema.Struct({
  threadId: ThreadId,
  title: Schema.optional(TrimmedNonEmptyString),
  elevatorSummary: Schema.optional(ElevatorSummary),
  elevatorSummaryMessageCount: Schema.optional(NonNegativeInt),
  providerRuntimeExecutionTargetId: Schema.optional(ExecutionTargetId),
  workspaceExecutionTargetId: Schema.optional(ExecutionTargetId),
  executionTargetId: Schema.optional(ExecutionTargetId),
  modelSelection: Schema.optional(HistoricalModelSelection),
  branch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  worktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  updatedAt: IsoDateTime,
});

export const ThreadRuntimeModeSetPayload = Schema.Struct({
  threadId: ThreadId,
  runtimeMode: RuntimeMode,
  /** Absent on older events and on threads without a parent. */
  accessSource: Schema.optional(ThreadAccessSource),
  updatedAt: IsoDateTime,
});

export const ThreadInteractionModeSetPayload = Schema.Struct({
  threadId: ThreadId,
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.sync(() => DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  updatedAt: IsoDateTime,
});

export const ThreadMessageSentPayload = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  role: OrchestrationMessageRole,
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(ChatAttachment)),
  replyTo: Schema.optional(OrchestrationMessageReply),
  originSegments: Schema.optional(Schema.Array(MessageOriginSegment)),
  turnId: Schema.NullOr(TurnId),
  replace: Schema.optional(Schema.Boolean),
  streaming: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadTurnStartRequestedPayload = Schema.Struct({
  providerModeSelection: Schema.optional(ProviderModeSelection),

  releaseEmptyQueueHold: Schema.optional(Schema.Literal(true)),
  usageAttribution: Schema.optional(UsageAttribution),
  threadId: ThreadId,
  messageId: MessageId,
  replyTo: Schema.optional(OrchestrationMessageReply),
  modelSelection: Schema.optional(HistoricalModelSelection),
  titleSeed: Schema.optional(TrimmedNonEmptyString),
  runtimeMode: RuntimeMode.pipe(
    Schema.withDecodingDefault(Effect.sync(() => DEFAULT_RUNTIME_MODE)),
  ),
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.sync(() => DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  bootstrapSourceThreadId: Schema.optional(ThreadId),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
  /** Captured workspace used for this turn; never part of the visible chat transcript. */
  nextTurnWorkspace: Schema.optional(NextTurnWorkspace),
  createdAt: IsoDateTime,
});

/** Durable terminal state for a provider turn-start attempt. */
export const ThreadTurnStartFailedPayload = Schema.Struct({
  threadId: ThreadId,
  context: Schema.Literals(["message-validation", "provider-session-start", "provider-turn-start"]),
  detail: TrimmedNonEmptyString.check(Schema.isMaxLength(2_000)),
  /** Absent on events written before classification existed. */
  failureClass: Schema.optional(TurnStartFailureClass),
  /** Original request time when failure preceded binding; the previous concrete turn is unrelated. */
  unboundRequestAt: Schema.optional(IsoDateTime),
  /** The user message whose start failed. Absent on events written before it was recorded. */
  messageId: Schema.optional(MessageId),
  createdAt: IsoDateTime,
});

export const ThreadShellRunRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  shellCommand: Schema.String,
  createdAt: IsoDateTime,
});

export const ThreadTurnInterruptRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  turnId: Schema.optional(TurnId),
  pendingFlushIntent: Schema.optional(OrchestrationPendingInterruptFlushIntent),
  operation: Schema.optional(OrchestrationTurnControlOperation),
  createdAt: IsoDateTime,
});

export const ThreadTurnSteerRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  turnId: Schema.optional(TurnId),
  queuedPromptIds: Schema.Array(MessageId),
  operation: Schema.optional(OrchestrationTurnControlOperation),
  createdAt: IsoDateTime,
});

export const ThreadTurnControlSetPayload = Schema.Struct({
  threadId: ThreadId,
  operation: OrchestrationTurnControlOperation,
});

export const ThreadApprovalResponseRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  decision: ProviderApprovalDecision,
  createdAt: IsoDateTime,
});

export const ThreadUserInputResponseRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  answers: ProviderUserInputAnswers,
  createdAt: IsoDateTime,
});

export const ThreadCheckpointRevertRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  turnCount: NonNegativeInt,
  createdAt: IsoDateTime,
});

export const ThreadPathCheckpointCaptureRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  path: TrimmedNonEmptyString,
  createdAt: IsoDateTime,
});

export const ThreadPathCheckpointRestoreRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  path: TrimmedNonEmptyString,
  createdAt: IsoDateTime,
});

export const ThreadRevertedPayload = Schema.Struct({
  threadId: ThreadId,
  turnCount: NonNegativeInt,
});

export const ThreadSessionStopRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  operation: Schema.optional(OrchestrationTurnControlOperation),
  createdAt: IsoDateTime,
});

export const ThreadSessionSetPayload = Schema.Struct({
  threadId: ThreadId,
  session: OrchestrationSession,
});

export const ThreadProposedPlanUpsertedPayload = Schema.Struct({
  threadId: ThreadId,
  proposedPlan: OrchestrationProposedPlan,
});

export const ThreadTurnDiffCompletedPayload = Schema.Struct({
  threadId: ThreadId,
  turnId: TurnId,
  checkpointTurnCount: NonNegativeInt,
  checkpointRef: CheckpointRef,
  status: OrchestrationCheckpointStatus,
  files: Schema.Array(OrchestrationCheckpointFile),
  assistantMessageId: Schema.NullOr(MessageId),
  completedAt: IsoDateTime,
});

export const ThreadActivityAppendedPayload = Schema.Struct({
  threadId: ThreadId,
  activity: OrchestrationThreadActivity,
});

export const ThreadTaskUpsertedPayload = Schema.Struct({
  threadId: ThreadId,
  task: OrchestrationTask,
});

export const ThreadTaskRemovedPayload = Schema.Struct({
  threadId: ThreadId,
  taskId: RuntimeTaskId,
  source: OrchestrationTaskSource,
  freshness: OrchestrationTaskFreshness,
  replacement: Schema.optional(Schema.Literals(["snapshot", "explicit"])),
});

import { Effect, Schema } from "effect";
import {
  CheckpointRef,
  CommandId,
  ExecutionTargetId,
  EventId,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedString,
  TrimmedNonEmptyString,
  TurnId,
} from "../core/baseSchemas";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  ProviderInteractionMode,
  RuntimeMode,
} from "./orchestration.provider";
import { ChatAttachment } from "./orchestration.attachments";
import { HistoricalModelSelection } from "./orchestration.provider";
import { OrchestrationProject } from "./orchestration.project";
import { MessageOriginSegment } from "./orchestration.messageOrigin";
import { ThreadForkOrigin } from "./orchestration.fork";
import { OrchestrationTask } from "./orchestration.thread.tasks";
import { ThreadRecovery } from "./orchestration.recovery";
import { ThreadOrganizationField } from "./orchestration.organization";
import { PendingInteractionGate } from "./orchestration.pendingInteractionGate";
import { NextTurnWorkspace } from "../workspace/nextTurnWorkspace";
import { ProviderModeSelection } from "./orchestration.providerModes";

export const ELEVATOR_SUMMARY_MAX_CHARS = 150;
export const ElevatorSummary = TrimmedNonEmptyString.check(
  Schema.isMaxLength(ELEVATOR_SUMMARY_MAX_CHARS),
);
export type ElevatorSummary = typeof ElevatorSummary.Type;

export const OrchestrationMessageRole = Schema.Literals(["user", "assistant", "system"]);
export type OrchestrationMessageRole = typeof OrchestrationMessageRole.Type;

export const OrchestrationThreadPurpose = Schema.Literals(["standard", "side-chat"]);
export type OrchestrationThreadPurpose = typeof OrchestrationThreadPurpose.Type;

export const OrchestrationMessageReply = Schema.Struct({
  messageId: MessageId,
  role: OrchestrationMessageRole,
  createdAt: IsoDateTime,
  excerpt: Schema.String,
});
export type OrchestrationMessageReply = typeof OrchestrationMessageReply.Type;

export const OrchestrationMessage = Schema.Struct({
  id: MessageId,
  role: OrchestrationMessageRole,
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(ChatAttachment)),
  replyTo: Schema.optional(OrchestrationMessageReply),
  originSegments: Schema.optional(Schema.Array(MessageOriginSegment)),
  turnId: Schema.NullOr(TurnId),
  streaming: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type OrchestrationMessage = typeof OrchestrationMessage.Type;

export const OrchestrationProposedPlanId = TrimmedNonEmptyString;
export type OrchestrationProposedPlanId = typeof OrchestrationProposedPlanId.Type;

export const OrchestrationProposedPlan = Schema.Struct({
  id: OrchestrationProposedPlanId,
  turnId: Schema.NullOr(TurnId),
  planMarkdown: TrimmedNonEmptyString,
  implementedAt: Schema.NullOr(IsoDateTime).pipe(
    Schema.withDecodingDefault(Effect.sync(() => null)),
  ),
  implementationThreadId: Schema.NullOr(ThreadId).pipe(
    Schema.withDecodingDefault(Effect.sync(() => null)),
  ),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type OrchestrationProposedPlan = typeof OrchestrationProposedPlan.Type;

export const SourceProposedPlanReference = Schema.Struct({
  threadId: ThreadId,
  planId: OrchestrationProposedPlanId,
});
export type SourceProposedPlanReference = typeof SourceProposedPlanReference.Type;

export const ParentThreadReference = Schema.Struct({
  threadId: ThreadId,
  title: TrimmedNonEmptyString,
  // Optional while decoding legacy local projections; new references include it.
  projectId: Schema.optional(ProjectId),
});
export type ParentThreadReference = typeof ParentThreadReference.Type;

export const WatchingThreadReference = Schema.Struct({
  threadId: ThreadId,
  title: TrimmedNonEmptyString,
});
export type WatchingThreadReference = typeof WatchingThreadReference.Type;

export const OrchestrationSessionStatus = Schema.Literals([
  "idle",
  "starting",
  "running",
  "ready",
  "interrupted",
  "stopped",
  "error",
]);
export type OrchestrationSessionStatus = typeof OrchestrationSessionStatus.Type;

export const OrchestrationSession = Schema.Struct({
  retainedFamily: Schema.optional(Schema.Boolean),
  threadId: ThreadId,
  status: OrchestrationSessionStatus,
  providerName: Schema.NullOr(TrimmedNonEmptyString),
  runtimeMode: RuntimeMode.pipe(
    Schema.withDecodingDefault(Effect.sync(() => DEFAULT_RUNTIME_MODE)),
  ),
  activeTurnId: Schema.NullOr(TurnId),
  /** bigbud-owned provider-session incarnation fence. Legacy sessions decode as epoch zero. */
  sessionEpoch: Schema.optional(NonNegativeInt),
  reason: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(Effect.sync(() => null)),
  ),
  lastError: Schema.NullOr(TrimmedNonEmptyString),
  updatedAt: IsoDateTime,
});
export type OrchestrationSession = typeof OrchestrationSession.Type;

export const OrchestrationCheckpointFile = Schema.Struct({
  path: TrimmedNonEmptyString,
  kind: TrimmedNonEmptyString,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
});
export type OrchestrationCheckpointFile = typeof OrchestrationCheckpointFile.Type;

export const OrchestrationCheckpointStatus = Schema.Literals(["ready", "missing", "error"]);
export type OrchestrationCheckpointStatus = typeof OrchestrationCheckpointStatus.Type;

export const OrchestrationCheckpointSummary = Schema.Struct({
  turnId: TurnId,
  checkpointTurnCount: NonNegativeInt,
  checkpointRef: CheckpointRef,
  status: OrchestrationCheckpointStatus,
  files: Schema.Array(OrchestrationCheckpointFile),
  assistantMessageId: Schema.NullOr(MessageId),
  completedAt: IsoDateTime,
});
export type OrchestrationCheckpointSummary = typeof OrchestrationCheckpointSummary.Type;

export const OrchestrationThreadActivityTone = Schema.Literals([
  "info",
  "thinking",
  "tool",
  "approval",
  "error",
]);
export type OrchestrationThreadActivityTone = typeof OrchestrationThreadActivityTone.Type;

export const OrchestrationThreadActivity = Schema.Struct({
  id: EventId,
  tone: OrchestrationThreadActivityTone,
  kind: TrimmedNonEmptyString,
  summary: TrimmedNonEmptyString,
  payload: Schema.Unknown,
  turnId: Schema.NullOr(TurnId),
  sequence: Schema.optional(NonNegativeInt),
  createdAt: IsoDateTime,
  /** Set by bounded reads when the stored payload was too large to send. */
  payloadTruncated: Schema.optional(Schema.Boolean),
  /** Stored payload length in characters; present when `payloadTruncated` is set. */
  payloadLength: Schema.optional(NonNegativeInt),
});
export type OrchestrationThreadActivity = typeof OrchestrationThreadActivity.Type;

export * from "./orchestration.thread.tasks";

import { TurnTerminalOutcome } from "./orchestration.turnSettled";

export const OrchestrationLatestTurnState = Schema.Literals([
  "running",
  "interrupted",
  "completed",
  "error",
]);
export type OrchestrationLatestTurnState = typeof OrchestrationLatestTurnState.Type;

export const OrchestrationLatestTurn = Schema.Struct({
  /** Absent on legacy/inferred turns. Only native settlement is completion evidence. */
  terminalOutcome: Schema.optional(TurnTerminalOutcome),
  turnId: TurnId,
  state: OrchestrationLatestTurnState,
  requestedAt: IsoDateTime,
  startedAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
  assistantMessageId: Schema.NullOr(MessageId),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
});
export type OrchestrationLatestTurn = typeof OrchestrationLatestTurn.Type;

export const OrchestrationQueuedPrompt = Schema.Struct({
  id: MessageId,
  text: TrimmedString,
  createdAt: IsoDateTime,
  /** Optional fields keep legacy queued-prompt events and snapshots decodable. */
  attachments: Schema.optional(Schema.Array(ChatAttachment)),
  replyTo: Schema.optional(OrchestrationMessageReply),
  modelSelection: Schema.optional(HistoricalModelSelection),
  titleSeed: Schema.optional(TrimmedNonEmptyString),
  providerModeSelection: Schema.optional(ProviderModeSelection),
  runtimeMode: Schema.optional(RuntimeMode),
  interactionMode: Schema.optional(ProviderInteractionMode),
  bootstrapSourceThreadId: Schema.optional(ThreadId),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
  /** Captured at enqueue time so retries cannot retarget an already-submitted prompt. */
  nextTurnWorkspace: Schema.optional(NextTurnWorkspace),
  originSegments: Schema.optional(Schema.Array(MessageOriginSegment)),
  /**
   * The message is already in the transcript; the provider refused it as busy. Flushing
   * redelivers it under the same message ID instead of adding a second message.
   */
  alreadySent: Schema.optional(Schema.Boolean),
  pendingInteractionGate: Schema.optional(PendingInteractionGate),
});
export type OrchestrationQueuedPrompt = typeof OrchestrationQueuedPrompt.Type;

export const OrchestrationTurnControlAction = Schema.Literals([
  "steer",
  "interrupt-and-continue",
  "stop",
]);
export type OrchestrationTurnControlAction = typeof OrchestrationTurnControlAction.Type;

export const OrchestrationTurnControlStrategy = Schema.Literals([
  "pending-selection",
  "native-steer",
  "interrupt-continue",
  "stop-session",
]);
export type OrchestrationTurnControlStrategy = typeof OrchestrationTurnControlStrategy.Type;

export const OrchestrationTurnControlState = Schema.Literals([
  "requested",
  "provider-acknowledged",
  "waiting-for-settlement",
  "completed",
  "failed",
  "ambiguous",
  "superseded",
  "cancelled",
]);
export type OrchestrationTurnControlState = typeof OrchestrationTurnControlState.Type;

/** Durable provider-neutral operation and exact queue-prefix reservation. */
export const OrchestrationTurnControlOperation = Schema.Struct({
  operationId: CommandId,
  action: OrchestrationTurnControlAction,
  reservedPromptIds: Schema.Array(MessageId),
  sessionEpoch: NonNegativeInt,
  expectedTurnId: Schema.NullOr(TurnId),
  strategy: OrchestrationTurnControlStrategy,
  state: OrchestrationTurnControlState,
  requestedAt: IsoDateTime,
  updatedAt: IsoDateTime,
  acknowledgedAt: Schema.optional(IsoDateTime),
  settledAt: Schema.optional(IsoDateTime),
  error: Schema.optional(TrimmedNonEmptyString),
  deliveryAmbiguous: Schema.optional(Schema.Boolean),
});
export type OrchestrationTurnControlOperation = typeof OrchestrationTurnControlOperation.Type;

/** Durable Send now request; its captured prefix must be consumed exactly once. */
export const OrchestrationPendingInterruptFlushIntent = Schema.Struct({
  intentId: CommandId,
  requestedTurnId: Schema.optional(Schema.NullOr(TurnId)),
  queuedPromptIds: Schema.Array(MessageId),
  requestedAt: IsoDateTime,
});
export type OrchestrationPendingInterruptFlushIntent =
  typeof OrchestrationPendingInterruptFlushIntent.Type;

/** A requested turn the provider has not bound yet; queued prompts wait behind it. */
export const OrchestrationPendingTurnStart = Schema.Struct({
  messageId: MessageId,
  requestedAt: IsoDateTime,
  /** Sequence of the `thread.turn-start-requested` event that opened the gate. */
  requestedSequence: Schema.optional(NonNegativeInt),
});
export type OrchestrationPendingTurnStart = typeof OrchestrationPendingTurnStart.Type;

export const OrchestrationThread = Schema.Struct({
  id: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  purpose: Schema.optional(OrchestrationThreadPurpose),
  elevatorSummary: Schema.NullOr(ElevatorSummary).pipe(
    Schema.withDecodingDefault(Effect.sync(() => null)),
  ),
  elevatorSummaryMessageCount: NonNegativeInt.pipe(
    Schema.withDecodingDefault(Effect.sync(() => 0)),
  ),
  providerRuntimeExecutionTargetId: Schema.optional(ExecutionTargetId),
  workspaceExecutionTargetId: Schema.optional(ExecutionTargetId),
  executionTargetId: Schema.optional(ExecutionTargetId),
  modelSelection: HistoricalModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.sync(() => DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  /** Null or absent: derive the selection from the two legacy values. */
  providerModeSelection: Schema.optional(Schema.NullOr(ProviderModeSelection)),
  pendingSelection: Schema.optional(Schema.NullOr(ProviderModeSelection)),
  /** Whether a child's access follows its parent. Absent means true (the default). */
  accessFollowsParent: Schema.optional(Schema.Boolean),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  latestTurn: Schema.NullOr(OrchestrationLatestTurn),
  queuedPrompts: Schema.optional(Schema.Array(OrchestrationQueuedPrompt)).pipe(
    Schema.withDecodingDefault(Effect.sync(() => [])),
  ),
  pendingInterruptFlushIntent: Schema.optional(
    Schema.NullOr(OrchestrationPendingInterruptFlushIntent),
  ).pipe(Schema.withDecodingDefault(Effect.sync(() => null))),
  pendingTurnControlOperation: Schema.optional(
    Schema.NullOr(OrchestrationTurnControlOperation),
  ).pipe(Schema.withDecodingDefault(Effect.sync(() => null))),
  queueHold: Schema.optional(Schema.Boolean).pipe(
    Schema.withDecodingDefault(Effect.sync(() => false)),
  ),
  pendingTurnStart: Schema.optional(Schema.NullOr(OrchestrationPendingTurnStart)).pipe(
    Schema.withDecodingDefault(Effect.sync(() => null)),
  ),
  /** Sleep and wake recovery notice. Absent on snapshots written before recovery existed. */
  recovery: Schema.optional(Schema.NullOr(ThreadRecovery)).pipe(
    Schema.withDecodingDefault(Effect.sync(() => null)),
  ),
  /** Inyosira organization. Absent on snapshots written before organization existed. */
  organization: ThreadOrganizationField,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime).pipe(Schema.withDecodingDefault(Effect.sync(() => null))),
  pinnedAt: Schema.optional(Schema.NullOr(IsoDateTime)).pipe(
    Schema.withDecodingDefault(Effect.sync(() => null)),
  ),
  deletingAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  deletedAt: Schema.NullOr(IsoDateTime),
  parentThread: Schema.optional(ParentThreadReference),
  forkOrigin: Schema.optional(ThreadForkOrigin),
  messages: Schema.Array(OrchestrationMessage),
  proposedPlans: Schema.Array(OrchestrationProposedPlan).pipe(
    Schema.withDecodingDefault(Effect.sync(() => [])),
  ),
  // Optional for snapshots created before durable task projection was introduced.
  tasks: Schema.optional(Schema.Array(OrchestrationTask)).pipe(
    Schema.withDecodingDefault(Effect.sync(() => [])),
  ),
  activities: Schema.Array(OrchestrationThreadActivity),
  checkpoints: Schema.Array(OrchestrationCheckpointSummary),
  session: Schema.NullOr(OrchestrationSession),
  watchingThreads: Schema.Array(WatchingThreadReference).pipe(
    Schema.withDecodingDefault(Effect.sync(() => [])),
  ),
});
export type OrchestrationThread = typeof OrchestrationThread.Type;

export const OrchestrationReadModel = Schema.Struct({
  snapshotSequence: NonNegativeInt,
  projects: Schema.Array(OrchestrationProject),
  threads: Schema.Array(OrchestrationThread),
  updatedAt: IsoDateTime,
});
export type OrchestrationReadModel = typeof OrchestrationReadModel.Type;

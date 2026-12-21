import { Schema } from "effect";
import { ExecutionTargetId, NonNegativeInt, TrimmedNonEmptyString } from "../core/baseSchemas";
import {
  ApprovalRequestId,
  EventId,
  IsoDateTime,
  MessageId,
  ProviderItemId,
  ThreadId,
  TurnId,
} from "../core/baseSchemas";
import {
  ChatAttachment,
  ModelSelection,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  ProviderApprovalDecision,
  ProviderApprovalPolicy,
  ProviderInteractionMode,
  ProviderKind,
  ProviderRequestKind,
  ProviderSandboxMode,
  ProviderUserInputAnswers,
  RuntimeMode,
} from "./orchestration";
import { ProviderModeSelection } from "./orchestration.providerModes";

const ProviderSessionStatus = Schema.Literals([
  "connecting",
  "ready",
  "running",
  "error",
  "closed",
]);

export const ProviderSession = Schema.Struct({
  retainedFamily: Schema.optional(Schema.Boolean),
  provider: ProviderKind,
  status: ProviderSessionStatus,
  runtimeMode: RuntimeMode,
  providerRuntimeExecutionTargetId: Schema.optional(ExecutionTargetId),
  workspaceExecutionTargetId: Schema.optional(ExecutionTargetId),
  executionTargetId: Schema.optional(ExecutionTargetId),
  cwd: Schema.optional(TrimmedNonEmptyString),
  model: Schema.optional(TrimmedNonEmptyString),
  threadId: ThreadId,
  resumeCursor: Schema.optional(Schema.Unknown),
  activeTurnId: Schema.optional(TurnId),
  sessionEpoch: Schema.optional(NonNegativeInt),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  lastError: Schema.optional(TrimmedNonEmptyString),
});
export type ProviderSession = typeof ProviderSession.Type;

export const ProviderSessionStartInput = Schema.Struct({
  threadId: ThreadId,
  provider: Schema.optional(ProviderKind),
  providerRuntimeExecutionTargetId: Schema.optional(ExecutionTargetId),
  workspaceExecutionTargetId: Schema.optional(ExecutionTargetId),
  executionTargetId: Schema.optional(ExecutionTargetId),
  cwd: Schema.optional(TrimmedNonEmptyString),
  modelSelection: Schema.optional(ModelSelection),
  resumeCursor: Schema.optional(Schema.Unknown),
  approvalPolicy: Schema.optional(ProviderApprovalPolicy),
  sandboxMode: Schema.optional(ProviderSandboxMode),
  runtimeMode: RuntimeMode,
  /** The thread's provider-native selection; absent means "derive from the legacy values". */
  providerModeSelection: Schema.optional(ProviderModeSelection),
  sessionEpoch: Schema.optional(NonNegativeInt),
});
export type ProviderSessionStartInput = typeof ProviderSessionStartInput.Type;

export const ProviderSendTurnInput = Schema.Struct({
  threadId: ThreadId,
  requestMessageId: Schema.optional(MessageId),
  /** Durable background ownership; never inferred from a process-local review ID. */
  learningJob: Schema.optional(
    Schema.Struct({ ownerThreadId: ThreadId, jobId: TrimmedNonEmptyString }),
  ),
  input: Schema.optional(TrimmedNonEmptyString),
  attachments: Schema.optional(
    Schema.Array(ChatAttachment).check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS)),
  ),
  modelSelection: Schema.optional(ModelSelection),
  interactionMode: Schema.optional(ProviderInteractionMode),
  /** The thread's provider-native selection; absent means "derive from the legacy values". */
  providerModeSelection: Schema.optional(ProviderModeSelection),
  sessionEpoch: Schema.optional(NonNegativeInt),
});
export type ProviderSendTurnInput = typeof ProviderSendTurnInput.Type;

export const ProviderTurnStartResult = Schema.Struct({
  threadId: ThreadId,
  turnId: TurnId,
  resumeCursor: Schema.optional(Schema.Unknown),
});
export type ProviderTurnStartResult = typeof ProviderTurnStartResult.Type;

export const ProviderInterruptTurnInput = Schema.Struct({
  threadId: ThreadId,
  turnId: Schema.optional(TurnId),
  sessionEpoch: Schema.optional(NonNegativeInt),
});
export type ProviderInterruptTurnInput = typeof ProviderInterruptTurnInput.Type;

export const ProviderSteerTurnInput = Schema.Struct({
  threadId: ThreadId,
  turnId: Schema.optional(TurnId),
  input: TrimmedNonEmptyString,
  sessionEpoch: Schema.optional(NonNegativeInt),
});
export type ProviderSteerTurnInput = typeof ProviderSteerTurnInput.Type;

export const ProviderActiveTurnInspectionStatus = Schema.Literals([
  "running",
  "waiting-for-user",
  "completed",
  "failed",
  "missing",
  "unavailable",
]);
export type ProviderActiveTurnInspectionStatus = typeof ProviderActiveTurnInspectionStatus.Type;

export const ProviderActiveTurnEvidence = Schema.Struct({
  source: TrimmedNonEmptyString,
  detail: Schema.optional(TrimmedNonEmptyString),
});
export type ProviderActiveTurnEvidence = typeof ProviderActiveTurnEvidence.Type;

export const ProviderActiveTurnInspection = Schema.Struct({
  status: ProviderActiveTurnInspectionStatus,
  observedAt: IsoDateTime,
  lastActivityAt: Schema.optional(IsoDateTime),
  completionEvidence: Schema.optional(ProviderActiveTurnEvidence),
  errorEvidence: Schema.optional(ProviderActiveTurnEvidence),
});
export type ProviderActiveTurnInspection = typeof ProviderActiveTurnInspection.Type;

export const ProviderStopSessionInput = Schema.Struct({
  threadId: ThreadId,
  sessionEpoch: Schema.optional(NonNegativeInt),
});
export type ProviderStopSessionInput = typeof ProviderStopSessionInput.Type;

export const ProviderRespondToRequestInput = Schema.Struct({
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  decision: ProviderApprovalDecision,
});
export type ProviderRespondToRequestInput = typeof ProviderRespondToRequestInput.Type;

export const ProviderRespondToUserInputInput = Schema.Struct({
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  answers: ProviderUserInputAnswers,
});
export type ProviderRespondToUserInputInput = typeof ProviderRespondToUserInputInput.Type;

const ProviderEventKind = Schema.Literals(["session", "notification", "request", "error"]);

export const ProviderEvent = Schema.Struct({
  id: EventId,
  kind: ProviderEventKind,
  provider: ProviderKind,
  threadId: ThreadId,
  createdAt: IsoDateTime,
  sessionEpoch: Schema.optional(NonNegativeInt),
  method: TrimmedNonEmptyString,
  message: Schema.optional(TrimmedNonEmptyString),
  turnId: Schema.optional(TurnId),
  itemId: Schema.optional(ProviderItemId),
  requestId: Schema.optional(ApprovalRequestId),
  requestKind: Schema.optional(ProviderRequestKind),
  textDelta: Schema.optional(Schema.String),
  payload: Schema.optional(Schema.Unknown),
});
export type ProviderEvent = typeof ProviderEvent.Type;

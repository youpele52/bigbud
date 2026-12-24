import { Schema } from "effect";

export const TrimmedString = Schema.Trim;
export const TrimmedNonEmptyString = TrimmedString.check(Schema.isNonEmpty());

export const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const PositiveInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

export const IsoDateTime = Schema.String;
export type IsoDateTime = typeof IsoDateTime.Type;
export const ExecutionTargetId = TrimmedNonEmptyString;
export type ExecutionTargetId = typeof ExecutionTargetId.Type;
export const LOCAL_EXECUTION_TARGET_ID: ExecutionTargetId = "local";
export function resolveExecutionTargetId(
  executionTargetId: ExecutionTargetId | null | undefined,
): ExecutionTargetId {
  return executionTargetId ?? LOCAL_EXECUTION_TARGET_ID;
}

export function isLocalExecutionTargetId(
  executionTargetId: ExecutionTargetId | null | undefined,
): boolean {
  return resolveExecutionTargetId(executionTargetId) === LOCAL_EXECUTION_TARGET_ID;
}

export function isRemoteExecutionTargetId(
  executionTargetId: ExecutionTargetId | null | undefined,
): boolean {
  return !isLocalExecutionTargetId(executionTargetId);
}

/**
 * Construct a branded identifier. Enforces non-empty trimmed strings
 */
const makeEntityId = <Brand extends string>(brand: Parameters<typeof Schema.brand<Brand>>[0]) =>
  TrimmedNonEmptyString.pipe(Schema.brand<Brand>(brand));

export const ThreadId = makeEntityId("ThreadId");
export type ThreadId = typeof ThreadId.Type;
export const ProjectId = makeEntityId("ProjectId");
export type ProjectId = typeof ProjectId.Type;
export const NoteId = makeEntityId("NoteId");
export type NoteId = typeof NoteId.Type;
export const KanbanCardId = makeEntityId("KanbanCardId");
export type KanbanCardId = typeof KanbanCardId.Type;
export const CommandId = makeEntityId("CommandId");
export type CommandId = typeof CommandId.Type;
export const EventId = makeEntityId("EventId");
export type EventId = typeof EventId.Type;
export const MessageId = makeEntityId("MessageId");
export type MessageId = typeof MessageId.Type;
export const TurnId = makeEntityId("TurnId");
export type TurnId = typeof TurnId.Type;

export const ProviderItemId = makeEntityId("ProviderItemId");
export type ProviderItemId = typeof ProviderItemId.Type;
export const RuntimeSessionId = makeEntityId("RuntimeSessionId");
export type RuntimeSessionId = typeof RuntimeSessionId.Type;
export const RuntimeItemId = makeEntityId("RuntimeItemId");
export type RuntimeItemId = typeof RuntimeItemId.Type;
export const RuntimeRequestId = makeEntityId("RuntimeRequestId");
export type RuntimeRequestId = typeof RuntimeRequestId.Type;
export const RuntimeTaskId = makeEntityId("RuntimeTaskId");
export type RuntimeTaskId = typeof RuntimeTaskId.Type;
export const ApprovalRequestId = makeEntityId("ApprovalRequestId");
export type ApprovalRequestId = typeof ApprovalRequestId.Type;
export const CheckpointRef = makeEntityId("CheckpointRef");
export type CheckpointRef = typeof CheckpointRef.Type;
export const AutomationId = makeEntityId("AutomationId");
export type AutomationId = typeof AutomationId.Type;
export const AutomationRunId = makeEntityId("AutomationRunId");
export type AutomationRunId = typeof AutomationRunId.Type;

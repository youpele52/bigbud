import { ApprovalRequestId, MessageId, ProjectId, TurnId } from "@bigbud/contracts";

export const asProjectId = (value: string): ProjectId => ProjectId.makeUnsafe(value);
export const asApprovalRequestId = (value: string): ApprovalRequestId =>
  ApprovalRequestId.makeUnsafe(value);
export const asMessageId = (value: string): MessageId => MessageId.makeUnsafe(value);
export const asTurnId = (value: string): TurnId => TurnId.makeUnsafe(value);

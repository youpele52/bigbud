import { ApprovalRequestId, MessageId, ProjectId, TurnId } from "@bigbud/contracts";

export const asProjectId = (value: string): ProjectId => ProjectId.make(value);
export const asApprovalRequestId = (value: string): ApprovalRequestId =>
  ApprovalRequestId.make(value);
export const asMessageId = (value: string): MessageId => MessageId.make(value);
export const asTurnId = (value: string): TurnId => TurnId.make(value);

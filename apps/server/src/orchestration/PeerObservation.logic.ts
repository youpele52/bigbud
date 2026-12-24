import { createHash } from "node:crypto";
import { CommandId, MessageId, type ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { OrchestrationEvent } from "@bigbud/contracts/orchestration/orchestration.events.ts";

// A server-authored terminal message, not a provider turn, model output or grant.
// Bind it to this request only; never clear a later pending start on replay.
export const peerObservationPrefix = "server:peer-observation:";
export function peerObservationIds(
  threadId: ThreadId,
  request: { messageId: MessageId; requestedAt: string },
) {
  const digest = createHash("sha256")
    .update(JSON.stringify([threadId, request.messageId, request.requestedAt]))
    .digest("hex");
  return {
    commandId: CommandId.make(`${peerObservationPrefix}${digest}`),
    messageId: MessageId.make(`peer-observation-${digest}`),
  };
}
export function isPeerObservation(event: OrchestrationEvent) {
  return (
    event.type === "thread.message-sent" &&
    event.payload.role === "assistant" &&
    event.payload.turnId === null &&
    !event.payload.streaming &&
    event.commandId?.startsWith(peerObservationPrefix) === true
  );
}
export function matchesPeerObservation(
  event: Extract<OrchestrationEvent, { type: "thread.message-sent" }>,
  request: { messageId: MessageId; requestedAt: string },
) {
  if (!isPeerObservation(event)) return false;
  const ids = peerObservationIds(event.payload.threadId, request);
  return event.commandId === ids.commandId && event.payload.messageId === ids.messageId;
}

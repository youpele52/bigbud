import type { OrchestrationEvent } from "@bigbud/contracts/orchestration/orchestration.events.ts";
import {
  isQueueFlushCommandId,
  isUntrustedCommandId,
  trustedChatText,
  userTypedText,
} from "../orchestration-tools/ThreadCoordinationConfirmation.trust.ts";

import type { ChatPathReferenceAttachment } from "@bigbud/contracts/orchestration/orchestration.attachments.ts";

export interface WorkspaceUserSegment {
  readonly references?: readonly ChatPathReferenceAttachment[];
  readonly threadId: string;
  readonly turnSequence: number;
  readonly messageId: string;
  readonly commandId: string;
  readonly sourceSequence: number;
  readonly text: string;
}

/** Called at admission with server events, never with a tool-supplied message ID or history. */
export function workspaceUserSegments(
  start: Extract<OrchestrationEvent, { type: "thread.turn-start-requested" }>,
  history: readonly OrchestrationEvent[],
): WorkspaceUserSegment[] {
  const { threadId, messageId } = start.payload;
  if (
    start.aggregateKind !== "thread" ||
    start.aggregateId !== threadId ||
    !start.commandId?.trim() ||
    isUntrustedCommandId(start.commandId)
  )
    return [];
  const prior = history.filter(
    (event) =>
      event.aggregateKind === "thread" &&
      event.aggregateId === threadId &&
      event.sequence < start.sequence &&
      "threadId" in event.payload &&
      event.payload.threadId === threadId,
  );
  const messages = prior.filter(
    (event) =>
      event.type === "thread.message-sent" &&
      event.commandId === start.commandId &&
      event.payload.messageId === messageId,
  );
  const message = messages[0];
  if (
    messages.length !== 1 ||
    message?.type !== "thread.message-sent" ||
    message.payload.role !== "user" ||
    userTypedText(message.payload.text, message.payload.originSegments) === null
  )
    return [];
  const base = { threadId, turnSequence: start.sequence };
  const flushes = prior.filter(
    (event) =>
      event.type === "thread.queued-prompts-flushed" && event.commandId === start.commandId,
  );
  if (!flushes.length && !isQueueFlushCommandId(start.commandId)) {
    const text = trustedChatText(message);
    const references = message.payload.attachments?.filter((a) => a.type === "path");
    return text?.trim()
      ? [
          {
            ...base,
            messageId,
            commandId: start.commandId,
            sourceSequence: message.sequence,
            text,
            ...(references?.length ? { references } : {}),
          },
        ]
      : [];
  }
  const flush = flushes[0];
  if (
    flushes.length !== 1 ||
    flush?.type !== "thread.queued-prompts-flushed" ||
    flush.sequence >= message.sequence ||
    flush.payload.messageIds[0] !== messageId ||
    new Set(flush.payload.messageIds).size !== flush.payload.messageIds.length
  )
    return [];
  // The merged display message can include injected separators and lost attachments.
  // Never combine text from two prompts into a single authorization clause.
  const segments: WorkspaceUserSegment[] = [];
  for (const id of flush.payload.messageIds) {
    const matches = prior.filter(
      (event) =>
        event.type === "thread.prompt-queued" &&
        event.sequence < flush.sequence &&
        event.payload.prompt.id === id,
    );
    const queued = matches[0];
    if (
      matches.length !== 1 ||
      queued?.type !== "thread.prompt-queued" ||
      !queued.commandId?.trim() ||
      isQueueFlushCommandId(queued.commandId)
    )
      return [];
    const text = trustedChatText(queued);
    if (!text?.trim()) return [];
    const references = queued.payload.prompt.attachments?.filter((a) => a.type === "path");
    segments.push({
      ...(references?.length ? { references } : {}),
      ...base,
      messageId: id,
      commandId: queued.commandId,
      sourceSequence: queued.sequence,
      text,
    });
  }
  return segments;
}

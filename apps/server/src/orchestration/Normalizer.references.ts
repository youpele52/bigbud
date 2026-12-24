import { Effect } from "effect";
import type { UploadChatAttachment } from "@bigbud/contracts/orchestration/orchestration.attachments.ts";
import { OrchestrationDispatchCommandError } from "@bigbud/contracts/orchestration/orchestration.rpc.ts";

import {
  createNormalizedAttachmentId,
  type NormalizedAttachmentCommand,
} from "./Normalizer.attachmentIdentity.ts";

export type UploadReferenceAttachment = Extract<
  UploadChatAttachment,
  { type: "thread" | "project" }
>;

/**
 * Thread and project references carry identity only: no bytes, no filesystem access. Everything
 * descriptive about the target is resolved from server state when the provider input is built.
 */
export const normalizeReferenceAttachment = Effect.fn("normalizeReferenceAttachment")(function* (
  command: NormalizedAttachmentCommand,
  index: number,
  attachment: UploadReferenceAttachment,
) {
  const attachmentId = createNormalizedAttachmentId(command, index, attachment);
  if (!attachmentId) {
    return yield* new OrchestrationDispatchCommandError({
      message: "Failed to create a safe attachment id.",
    });
  }

  if (attachment.type === "project") {
    return {
      type: "project" as const,
      id: attachmentId,
      name: attachment.name,
      mimeType: attachment.mimeType,
      sizeBytes: attachment.sizeBytes,
      projectId: attachment.projectId,
      title: attachment.title,
    };
  }

  return {
    type: "thread" as const,
    id: attachmentId,
    name: attachment.name,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.sizeBytes,
    threadId: attachment.threadId,
    title: attachment.title,
    ...(command.type === "thread.message.submit" && attachment.watchForCompletion !== undefined
      ? { watchForCompletion: attachment.watchForCompletion }
      : {}),
  };
});

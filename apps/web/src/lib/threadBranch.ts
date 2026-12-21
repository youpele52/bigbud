/**
 * Thread branching utilities.
 *
 * Handles message filtering, capping, and preparation for branch operations.
 */
import { type MessageId, type ProjectId, type ThreadId } from "@bigbud/contracts";
import type {
  WorkspaceItemReference,
  WorkspaceReference,
} from "@bigbud/contracts/orchestration/orchestration.attachments.ts";
import type { MessageOriginSegment } from "@bigbud/contracts/orchestration/orchestration.messageOrigin.ts";
import { isHandoffSeedMessage } from "./handoff.seed";
import { newMessageId } from "./utils";

/**
 * Maximum seed messages allowed by server to prevent event amplification.
 * @see apps/server/src/orchestration/deciderThreads.lifecycle.ts
 */
export const MAX_SEED_MESSAGES = 200;

export class ThreadBranchError extends Error {
  override readonly name = "ThreadBranchError";
}

export interface SeedMessageInput {
  readonly id: string;
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly attachments?: ReadonlyArray<
    | {
        readonly type: "image";
        readonly id: string;
        readonly name: string;
        readonly mimeType: string;
        readonly sizeBytes: number;
      }
    | {
        readonly type: "file";
        readonly id: string;
        readonly name: string;
        readonly mimeType: string;
        readonly sizeBytes: number;
        readonly sourcePath?: string;
        readonly workspaceItem?: WorkspaceItemReference;
      }
    | {
        readonly type: "path";
        readonly id: string;
        readonly name: string;
        readonly mimeType: string;
        readonly sizeBytes: 0;
        readonly path: string;
        readonly workspace?: WorkspaceReference;
        readonly workspaceItem?: WorkspaceItemReference;
        readonly entryKind: "file" | "directory";
      }
    | {
        readonly type: "thread";
        readonly id: string;
        readonly name: string;
        readonly mimeType: "application/x-bigbud-thread-reference";
        readonly sizeBytes: 0;
        readonly threadId: ThreadId;
        readonly title: string;
      }
    | {
        readonly type: "project";
        readonly id: string;
        readonly name: string;
        readonly mimeType: "application/x-bigbud-project-reference";
        readonly sizeBytes: 0;
        readonly projectId: ProjectId;
        readonly title: string;
      }
  >;
  readonly streaming: boolean;
  readonly createdAt: string;
  readonly completedAt?: string | null | undefined;
}

export interface SeedMessageOutput {
  readonly id: MessageId;
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly attachments?: ReadonlyArray<
    | {
        readonly type: "image";
        readonly id: string;
        readonly name: string;
        readonly mimeType: string;
        readonly sizeBytes: number;
      }
    | {
        readonly type: "file";
        readonly id: string;
        readonly name: string;
        readonly mimeType: string;
        readonly sizeBytes: number;
        readonly sourcePath?: string;
        readonly workspaceItem?: WorkspaceItemReference;
      }
    | {
        readonly type: "path";
        readonly id: string;
        readonly name: string;
        readonly mimeType: string;
        readonly sizeBytes: 0;
        readonly path: string;
        readonly workspace?: WorkspaceReference;
        readonly workspaceItem?: WorkspaceItemReference;
        readonly entryKind: "file" | "directory";
      }
    | {
        readonly type: "thread";
        readonly id: string;
        readonly name: string;
        readonly mimeType: "application/x-bigbud-thread-reference";
        readonly sizeBytes: 0;
        readonly threadId: ThreadId;
        readonly title: string;
      }
    | {
        readonly type: "project";
        readonly id: string;
        readonly name: string;
        readonly mimeType: "application/x-bigbud-project-reference";
        readonly sizeBytes: 0;
        readonly projectId: ProjectId;
        readonly title: string;
      }
  >;
  readonly originSegments?: ReadonlyArray<MessageOriginSegment>;
  readonly turnId: null;
  readonly streaming: false;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * Returns messages from the start of the thread through `upToMessageId` (inclusive).
 */
export function sliceMessagesForBranch(
  messages: ReadonlyArray<SeedMessageInput>,
  upToMessageId: MessageId,
): ReadonlyArray<SeedMessageInput> {
  const index = messages.findIndex((message) => message.id === upToMessageId);
  if (index === -1) {
    throw new ThreadBranchError("Branch point message not found.");
  }
  const target = messages[index];
  if (target?.streaming) {
    throw new ThreadBranchError("Wait for the message to finish before branching.");
  }
  return messages.slice(0, index + 1);
}

/**
 * Prepares seed messages for a branched thread.
 *
 * - Optionally truncates at `upToMessageId` (inclusive)
 * - Filters out streaming messages
 * - Caps to newest `MAX_SEED_MESSAGES` messages within the selected prefix
 * - Maps to the seed message format expected by `thread.create`
 */
export function prepareSeedMessagesForBranch(
  messages: ReadonlyArray<SeedMessageInput>,
  options?: { upToMessageId?: MessageId },
): ReadonlyArray<SeedMessageOutput> {
  const prefix = options?.upToMessageId
    ? sliceMessagesForBranch(messages, options.upToMessageId)
    : messages;
  return prepareSeedMessages(prefix);
}

/**
 * Prepares seed messages for a branched thread.
 *
 * - Filters out streaming messages
 * - Caps to newest `MAX_SEED_MESSAGES` messages
 * - Maps to the seed message format expected by `thread.create`
 *
 * @param messages Source thread messages
 * @returns Seed messages ready for `thread.create` command
 */
export function prepareSeedMessages(
  messages: ReadonlyArray<SeedMessageInput>,
): ReadonlyArray<SeedMessageOutput> {
  const nonStreaming = messages.filter((message) => !message.streaming);
  const pruned = nonStreaming.filter((message) => !isHandoffSeedMessage(message));
  const branchableMessages = pruned.length > 0 ? pruned : nonStreaming;
  const capped =
    branchableMessages.length > MAX_SEED_MESSAGES
      ? branchableMessages.slice(-MAX_SEED_MESSAGES)
      : branchableMessages;

  return capped.map((message) =>
    Object.assign(
      {
        id: newMessageId(),
        role: message.role,
        text: message.text,
      },
      message.attachments && message.attachments.length > 0
        ? {
            attachments: message.attachments.map((attachment) => {
              if (attachment.type === "image") {
                return {
                  type: "image" as const,
                  id: attachment.id,
                  name: attachment.name,
                  mimeType: attachment.mimeType,
                  sizeBytes: attachment.sizeBytes,
                };
              }
              if (attachment.type === "thread") {
                return {
                  type: "thread" as const,
                  id: attachment.id,
                  name: attachment.name,
                  mimeType: attachment.mimeType,
                  sizeBytes: attachment.sizeBytes,
                  threadId: attachment.threadId,
                  title: attachment.title,
                };
              }
              if (attachment.type === "project") {
                return {
                  type: "project" as const,
                  id: attachment.id,
                  name: attachment.name,
                  mimeType: attachment.mimeType,
                  sizeBytes: attachment.sizeBytes,
                  projectId: attachment.projectId,
                  title: attachment.title,
                };
              }
              if (attachment.type === "path") {
                return {
                  type: "path" as const,
                  id: attachment.id,
                  name: attachment.name,
                  mimeType: attachment.mimeType,
                  sizeBytes: attachment.sizeBytes,
                  path: attachment.path,
                  entryKind: attachment.entryKind,
                  ...(attachment.workspace ? { workspace: attachment.workspace } : {}),
                  ...(attachment.workspaceItem ? { workspaceItem: attachment.workspaceItem } : {}),
                };
              }
              return {
                type: "file" as const,
                id: attachment.id,
                name: attachment.name,
                mimeType: attachment.mimeType,
                sizeBytes: attachment.sizeBytes,
                ...(attachment.sourcePath ? { sourcePath: attachment.sourcePath } : {}),
                ...(attachment.workspaceItem ? { workspaceItem: attachment.workspaceItem } : {}),
              };
            }),
          }
        : {},
      {
        turnId: null,
        streaming: false as const,
        createdAt: message.createdAt,
        updatedAt: message.completedAt ?? message.createdAt,
      },
    ),
  );
}

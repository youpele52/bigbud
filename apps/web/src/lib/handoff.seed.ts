import type { ThreadId } from "@bigbud/contracts";
import type { SeedMessageOutput } from "./threadBranch";

import { useStore } from "../stores/main";
import { newMessageId } from "./utils";

const HANDOFF_SEED_PATH_MIME_TYPE = "text/markdown";
const HANDOFF_SEED_PATH_ENTRY_KIND = "file";

const HANDOFF_SEED_INSTRUCTION_LINES = [
  "Before answering later requests in this branched thread, read the handoff document at the attached path.",
  "Use that file as the authoritative summary/context for this branch.",
] as const;

function fileNameFromPath(filePath: string): string {
  const normalized = filePath.replaceAll("\\", "/");
  const segments = normalized.split("/").filter((segment) => segment.length > 0);
  return segments.at(-1) ?? "handoff.md";
}

export function buildHandoffSeedMessage(
  filePath: string,
  sourceThreadId?: ThreadId,
): SeedMessageOutput {
  const createdAt = new Date().toISOString();
  const text = [
    HANDOFF_SEED_INSTRUCTION_LINES[0],
    `Handoff file: ${filePath}`,
    HANDOFF_SEED_INSTRUCTION_LINES[1],
  ].join("\n");
  const sourceThread = sourceThreadId
    ? useStore.getState().threads.find((thread) => thread.id === sourceThreadId)
    : undefined;
  return {
    id: newMessageId(),
    role: "user",
    text,
    ...(sourceThread
      ? {
          originSegments: [
            {
              kind: "handoff" as const,
              actor: "agent" as const,
              text,
              sourceThreads: [{ threadId: sourceThread.id, title: sourceThread.title }],
              verified: false,
            },
          ],
        }
      : {}),
    attachments: [
      {
        type: "path",
        id: newMessageId(),
        name: fileNameFromPath(filePath),
        mimeType: HANDOFF_SEED_PATH_MIME_TYPE,
        sizeBytes: 0,
        path: filePath,
        entryKind: HANDOFF_SEED_PATH_ENTRY_KIND,
      },
    ],
    turnId: null,
    streaming: false,
    createdAt,
    updatedAt: createdAt,
  };
}

export function isHandoffSeedMessage(message: {
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly attachments?: ReadonlyArray<
    | {
        readonly type: "image";
      }
    | {
        readonly type: "file";
      }
    | {
        readonly type: "path";
        readonly mimeType: string;
        readonly sizeBytes: 0;
        readonly path: string;
        readonly entryKind: "file" | "directory";
      }
    | {
        readonly type: "thread";
      }
    | {
        readonly type: "project";
      }
  >;
}): boolean {
  if (message.role !== "user") {
    return false;
  }

  if (
    !HANDOFF_SEED_INSTRUCTION_LINES.every((line) => message.text.includes(line)) ||
    !message.text.includes("Handoff file: ")
  ) {
    return false;
  }

  if ((message.attachments?.length ?? 0) !== 1) {
    return false;
  }

  const [attachment] = message.attachments ?? [];
  return (
    attachment?.type === "path" &&
    !("workspace" in attachment && attachment.workspace) &&
    attachment.mimeType === HANDOFF_SEED_PATH_MIME_TYPE &&
    attachment.sizeBytes === 0 &&
    attachment.entryKind === HANDOFF_SEED_PATH_ENTRY_KIND &&
    attachment.path.length > 0
  );
}

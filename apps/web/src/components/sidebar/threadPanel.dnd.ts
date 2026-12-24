import { type ThreadId } from "@bigbud/contracts";

export const BIGBUD_THREAD_CONTEXT_DRAG_MIME = "application/x-bigbud-thread-context";

/** Contracts cap a reference attachment's thread and project ids at 255 characters. */
export const REFERENCE_ID_MAX_LENGTH = 255;

/** A dragged thread or project id the reference attachment contracts accept. */
export function isReferenceDragId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= REFERENCE_ID_MAX_LENGTH;
}

export interface ThreadContextDragPayload {
  threadId: ThreadId;
  title: string;
}

export function serializeThreadContextDragPayload(payload: ThreadContextDragPayload): string {
  return JSON.stringify(payload);
}

export function parseThreadContextDragPayload(value: string): ThreadContextDragPayload | null {
  try {
    const parsed = JSON.parse(value) as Partial<ThreadContextDragPayload>;
    if (
      !isReferenceDragId(parsed.threadId) ||
      typeof parsed.title !== "string" ||
      parsed.title.length === 0
    ) {
      return null;
    }
    return {
      threadId: parsed.threadId,
      title: parsed.title,
    };
  } catch {
    return null;
  }
}

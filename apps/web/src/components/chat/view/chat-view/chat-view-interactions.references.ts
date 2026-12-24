import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@bigbud/contracts";
import { randomUUID } from "~/lib/utils";

import {
  BIGBUD_PROJECT_CONTEXT_DRAG_MIME,
  parseProjectContextDragPayload,
} from "../../../sidebar/projectPanel.dnd";
import {
  BIGBUD_THREAD_CONTEXT_DRAG_MIME,
  parseThreadContextDragPayload,
} from "../../../sidebar/threadPanel.dnd";
import { toastManager } from "../../../ui/toast";
import type { ChatViewBaseState } from "./chat-view-base-state.hooks";

type ReferenceDropBase = Pick<
  ChatViewBaseState,
  "activeThreadId" | "composerFilesRef" | "composerImages" | "addComposerFile"
> &
  Partial<Pick<ChatViewBaseState, "activeThread" | "activeProject">>;

/** Sidebar drags that attach a bigbud thread or project as context. */
export const REFERENCE_CONTEXT_DRAG_MIMES = [
  BIGBUD_THREAD_CONTEXT_DRAG_MIME,
  BIGBUD_PROJECT_CONTEXT_DRAG_MIME,
] as const;

/** Contracts cap a reference attachment's name and title at 255 characters. */
export const REFERENCE_LABEL_MAX_LENGTH = 255;

/** A dropped label that fits the contract limit, never ending on half a surrogate pair. */
export function truncateReferenceLabel(label: string): string {
  if (label.length <= REFERENCE_LABEL_MAX_LENGTH) return label;
  return label
    .slice(0, REFERENCE_LABEL_MAX_LENGTH)
    .replace(/[\ud800-\udbff]$/u, "")
    .trimEnd();
}

export function hasReferenceContextDragData(types: ReadonlyArray<string>): boolean {
  return REFERENCE_CONTEXT_DRAG_MIMES.some((mime) => types.includes(mime));
}

/** Shared per-message limit for every composer attachment; toasts when the draft is full. */
export function hasRoomForComposerAttachment(
  base: Pick<ChatViewBaseState, "composerFilesRef" | "composerImages">,
): boolean {
  const nextCount = base.composerFilesRef.current.length + base.composerImages.length;
  if (nextCount < PROVIDER_SEND_TURN_MAX_ATTACHMENTS) return true;
  toastManager.add({
    type: "error",
    title: `You can attach up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} files per message.`,
  });
  return false;
}

/** Attaches a dropped sidebar thread. Returns whether the composer should take focus. */
export function attachThreadReferenceDrop(base: ReferenceDropBase, data: string): boolean {
  const payload = parseThreadContextDragPayload(data);
  if (!payload) return false;
  if (payload.threadId === base.activeThreadId) {
    toastManager.add({
      type: "error",
      title: "Cannot use a thread as context for itself.",
    });
    return false;
  }
  if (!hasRoomForComposerAttachment(base)) return false;
  const title = truncateReferenceLabel(payload.title);
  base.addComposerFile({
    type: "file",
    id: randomUUID(),
    name: title,
    mimeType: "application/x-bigbud-thread-reference",
    sizeBytes: 0,
    attachmentMode: "thread-reference",
    filePath: "",
    file: null,
    threadId: payload.threadId,
    threadTitle: title,
    watchForCompletion: true,
  });
  return true;
}

/**
 * Attaches a dropped sidebar project by identity only: the server resolves its host, path and
 * threads. Returns whether the composer should take focus.
 */
export function attachProjectReferenceDrop(base: ReferenceDropBase, data: string): boolean {
  const payload = parseProjectContextDragPayload(data);
  if (!payload) return false;
  const ownProjectId = base.activeThread?.projectId ?? base.activeProject?.id;
  if (payload.projectId === ownProjectId) {
    toastManager.add({
      type: "info",
      title: `This chat already works in ${payload.name}`,
    });
    return false;
  }
  const alreadyAttached = base.composerFilesRef.current.some(
    (file) => file.attachmentMode === "project-reference" && file.projectId === payload.projectId,
  );
  if (alreadyAttached) return true;
  if (!hasRoomForComposerAttachment(base)) return false;
  base.addComposerFile({
    type: "file",
    id: randomUUID(),
    name: truncateReferenceLabel(payload.name),
    mimeType: "application/x-bigbud-project-reference",
    sizeBytes: 0,
    attachmentMode: "project-reference",
    filePath: "",
    file: null,
    projectId: payload.projectId,
  });
  return true;
}

/**
 * Handles a thread or project reference drop. Returns `null` when the drop carries neither, so the
 * caller continues with file drops; otherwise whether the composer should take focus.
 */
export function attachReferenceContextDrop(
  base: ReferenceDropBase,
  dataTransfer: Pick<DataTransfer, "types" | "getData">,
): boolean | null {
  if (dataTransfer.types.includes(BIGBUD_THREAD_CONTEXT_DRAG_MIME)) {
    return attachThreadReferenceDrop(base, dataTransfer.getData(BIGBUD_THREAD_CONTEXT_DRAG_MIME));
  }
  if (dataTransfer.types.includes(BIGBUD_PROJECT_CONTEXT_DRAG_MIME)) {
    return attachProjectReferenceDrop(base, dataTransfer.getData(BIGBUD_PROJECT_CONTEXT_DRAG_MIME));
  }
  return null;
}

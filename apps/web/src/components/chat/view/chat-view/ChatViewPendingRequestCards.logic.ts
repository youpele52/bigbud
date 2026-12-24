import type { ChatViewThreadDerivedState } from "./chat-view-thread-derived.hooks";

/** Changes when a pending card appears or advances, so surfaces can keep it in view. */
export function pendingRequestScrollKey(
  thread: Pick<
    ChatViewThreadDerivedState,
    "activePendingApproval" | "activePendingUserInput" | "activePendingProgress"
  >,
): string | null {
  const approvalKey = thread.activePendingApproval?.requestId;
  const questionKey = thread.activePendingProgress
    ? `${thread.activePendingUserInput?.requestId}:${thread.activePendingProgress.questionIndex}`
    : undefined;
  return [approvalKey, questionKey].filter(Boolean).join("|") || null;
}

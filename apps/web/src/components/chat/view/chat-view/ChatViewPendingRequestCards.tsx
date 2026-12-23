import { cn } from "~/lib/utils";

import { PendingApprovalCard } from "../../composer/PendingApprovalCard";
import { type ChatViewInteractionsState } from "./chat-view-interactions.hooks";
import { type ChatViewRuntimeState } from "./chat-view-runtime.hooks";
import { type ChatViewThreadDerivedState } from "./chat-view-thread-derived.hooks";
import { ChatViewPendingQuestionCard } from "./ChatViewPendingQuestionCard";

/** What the thread is waiting on the user for: its permission request, then its question. */
export function ChatViewPendingRequestCards({
  thread,
  interactions,
  runtime,
  className,
}: {
  thread: ChatViewThreadDerivedState;
  interactions: ChatViewInteractionsState;
  runtime: Pick<ChatViewRuntimeState, "turnActions">;
  className?: string;
}) {
  const approval = thread.activePendingApproval;
  if (!approval && !(thread.activePendingUserInput && thread.activePendingProgress)) return null;
  return (
    <div className={cn("min-w-0 space-y-2", className)}>
      {approval ? (
        <PendingApprovalCard
          approval={approval}
          pendingCount={thread.pendingApprovals.length}
          isResponding={runtime.turnActions.respondingRequestIds.includes(approval.requestId)}
          onRespondToApproval={runtime.turnActions.onRespondToApproval}
        />
      ) : null}
      <ChatViewPendingQuestionCard thread={thread} interactions={interactions} />
    </div>
  );
}

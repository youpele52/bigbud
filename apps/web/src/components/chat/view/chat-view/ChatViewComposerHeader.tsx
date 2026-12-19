import { cn } from "~/lib/utils";
import { ComposerPendingApprovalPanel } from "../../composer/ComposerPendingApprovalPanel";
import { ComposerPlanFollowUpBanner } from "../../composer/ComposerPlanFollowUpBanner";
import { ChatViewHeldPromptQueue } from "./ChatViewHeldPromptQueue";
import type { ChatViewInteractionsState } from "./chat-view-interactions.hooks";
import type { ChatViewThreadDerivedState } from "./chat-view-thread-derived.hooks";

interface ChatViewComposerHeaderProps {
  threadId: string;
  thread: ChatViewThreadDerivedState;
  interactions: ChatViewInteractionsState;
  /** The compact composer shows no header. */
  compact?: boolean;
}

const SLOT_TOP = "rounded-t-[calc(var(--card-surface-radius)-1px)]";
const SLOT = "border-b border-border/65 bg-muted/20";

export function ChatViewComposerHeader({
  threadId,
  thread,
  interactions,
  compact = false,
}: ChatViewComposerHeaderProps) {
  // Pending questions render as a chat card (`ChatViewPendingQuestionCard`), never in here.
  if (compact) return null;
  return (
    <>
      {thread.activePendingApproval ? (
        <div className={cn(SLOT_TOP, SLOT)}>
          <ComposerPendingApprovalPanel
            approval={thread.activePendingApproval}
            pendingCount={thread.pendingApprovals.length}
          />
        </div>
      ) : thread.showPlanFollowUpPrompt && thread.activeProposedPlan ? (
        <ComposerPlanFollowUpBanner
          key={thread.activeProposedPlan.id}
          planTitle={interactions.planTitle}
          planId={thread.activeProposedPlan.id}
          threadId={threadId}
        />
      ) : null}
      <ChatViewHeldPromptQueue
        key={threadId}
        threadId={threadId}
        queue={interactions.promptQueue}
        canControl={!thread.isComposerApprovalState && !thread.isOpencodePendingUserInputMode}
        activeTurn={thread.activeSessionTurnRunning}
      />
    </>
  );
}

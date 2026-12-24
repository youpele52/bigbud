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

export function ChatViewComposerHeader({
  threadId,
  thread,
  interactions,
  compact = false,
}: ChatViewComposerHeaderProps) {
  // Pending permission requests and questions render as chat cards
  // (`ChatViewPendingRequestCards`), never in here; a pending permission request still hides the
  // plan follow-up banner.
  if (compact) return null;
  return (
    <>
      {!thread.activePendingApproval &&
      thread.showPlanFollowUpPrompt &&
      thread.activeProposedPlan ? (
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

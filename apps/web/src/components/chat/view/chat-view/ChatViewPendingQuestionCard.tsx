import { type ChatViewInteractionsState } from "./chat-view-interactions.hooks";
import { type ChatViewThreadDerivedState } from "./chat-view-thread-derived.hooks";
import { PendingUserInputPanel } from "./PendingUserInputPanel";

/** The thread's pending question as a chat card; every chat surface renders this one card. */
export function ChatViewPendingQuestionCard({
  thread,
  interactions,
}: {
  thread: ChatViewThreadDerivedState;
  interactions: ChatViewInteractionsState;
}) {
  const pendingUserInput = thread.activePendingUserInput;
  const progress = thread.activePendingProgress;
  if (!pendingUserInput || !progress) return null;
  const handlers = interactions.pendingUserInputHandlers;
  return (
    <div className="min-w-0" data-pending-question-card>
      <PendingUserInputPanel
        pendingUserInput={pendingUserInput}
        progress={progress}
        disabled={interactions.pendingAnswerDisabled ?? false}
        canSubmit={interactions.pendingAction?.isComplete ?? false}
        onSubmit={interactions.onSubmitPendingAnswer}
        onChangeCustomAnswer={handlers.onChangeActivePendingUserInputCustomAnswer}
        onToggleOption={handlers.onToggleActivePendingUserInputOption}
        onSelectQuestion={handlers.setActivePendingUserInputQuestionIndex}
      />
    </div>
  );
}

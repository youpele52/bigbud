import { useMemo } from "react";

import { deriveVisiblePromptSuggestion } from "../../../../logic/promptSuggestion.logic";
import { type ChatViewBaseState } from "./chat-view-base-state.hooks";
import { type ChatViewThreadDerivedState } from "./chat-view-thread-derived.hooks";

/** The suggested next prompt, or null while the composer is being used for something else. */
export function useChatViewComposerPromptSuggestion({
  base,
  thread,
}: {
  base: ChatViewBaseState;
  thread: ChatViewThreadDerivedState;
}): string | null {
  const suggestionThread = base.isServerThread ? base.activeThread : undefined;
  const suggestionBlocked =
    thread.isComposerApprovalState ||
    thread.isOpencodePendingUserInputMode ||
    thread.showPlanFollowUpPrompt ||
    base.composerDraft.shellMode;
  return useMemo(
    () =>
      suggestionThread && !suggestionBlocked
        ? (deriveVisiblePromptSuggestion(suggestionThread, base.settings.promptSuggestions)
            ?.suggestion ?? null)
        : null,
    [suggestionThread, suggestionBlocked, base.settings.promptSuggestions],
  );
}

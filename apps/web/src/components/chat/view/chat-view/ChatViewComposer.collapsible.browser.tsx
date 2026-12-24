import "../../../../index.css";

import { useRef } from "react";
import { page } from "vitest/browser";
import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { type ComposerPromptEditorHandle } from "../../composer/ComposerPromptEditor";
import { useChatViewComposerCollapse } from "./ChatViewComposer.collapse";
import { type ChatViewBaseState } from "./chat-view-base-state.hooks";
import { type ChatViewInteractionsState } from "./chat-view-interactions.hooks";
import { type ChatViewThreadDerivedState } from "./chat-view-thread-derived.hooks";

let latest: ReturnType<typeof useChatViewComposerCollapse> | null = null;

function CollapsibleHarness({ collapsible }: { collapsible: boolean }) {
  const composerEditorRef = useRef<ComposerPromptEditorHandle>(null);
  const composerFormRef = useRef<HTMLFormElement>(null);
  const base = {
    prompt: "",
    composerImages: [],
    composerFiles: [],
    composerAnnotations: [],
    composerTerminalContexts: [],
    composerDraft: { shellMode: false, replyTarget: null },
    isDragOverComposer: false,
    composerEditorRef,
    composerFormRef,
  } as unknown as ChatViewBaseState;
  const thread = {
    isComposerApprovalState: false,
    isOpencodePendingUserInputMode: false,
    activePendingUserInput: null,
    showPlanFollowUpPrompt: false,
    isSendBusy: false,
    isPreparingWorktree: false,
  } as unknown as ChatViewThreadDerivedState;
  const interactions = {
    promptQueue: { queuedPrompts: [] },
  } as unknown as ChatViewInteractionsState;
  const collapse = useChatViewComposerCollapse({
    base,
    thread,
    interactions,
    turnActive: false,
    voiceActive: false,
    menuOpen: false,
    collapsible,
    compact: false,
  });
  latest = collapse;
  return (
    <form ref={composerFormRef} data-testid="form" {...collapse.formHandlers}>
      <div className="p-px">
        <div className="border">
          <div ref={collapse.contentRef} className="h-24" />
        </div>
      </div>
    </form>
  );
}

const form = () => page.getByTestId("form").element() as HTMLFormElement;

describe("useChatViewComposerCollapse opt-in", () => {
  it("is inert when the composer is not collapsible", async () => {
    await render(<CollapsibleHarness collapsible={false} />);
    expect(latest?.collapsed).toBe(false);
    expect(latest?.morph).toBeUndefined();
    expect(latest?.formHandlers).toEqual({});
    expect(form().style.minHeight).toBe("");
  });

  it("collapses and reserves the expanded height when collapsible", async () => {
    await render(<CollapsibleHarness collapsible />);
    expect(latest?.collapsed).toBe(true);
    expect(latest?.morph).toBeDefined();
    expect(Object.keys(latest?.formHandlers ?? {})).toEqual(["onFocus", "onBlur", "onMouseDown"]);
    expect(form().style.minHeight).toBe("100px");
  });
});

import "../../../../index.css";

import { useRef } from "react";
import { page } from "vitest/browser";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { type ComposerPromptEditorHandle } from "../../composer/ComposerPromptEditor";
import {
  type ComposerCollapseMode,
  useChatViewComposerCollapse,
} from "./ChatViewComposer.collapse";
import { type ChatViewBaseState } from "./chat-view-base-state.hooks";
import { type ChatViewInteractionsState } from "./chat-view-interactions.hooks";
import { type ChatViewThreadDerivedState } from "./chat-view-thread-derived.hooks";

let latest: ReturnType<typeof useChatViewComposerCollapse> | null = null;

function CollapsibleHarness({
  collapseMode,
  menuOpen = false,
}: {
  collapseMode?: ComposerCollapseMode;
  menuOpen?: boolean;
}) {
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
    menuOpen,
    collapseMode,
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
  it("is inert without a collapse mode", async () => {
    await render(<CollapsibleHarness />);
    expect(latest?.collapsed).toBe(false);
    expect(latest?.morph).toBeUndefined();
    expect(latest?.formHandlers).toEqual({});
    expect(form().style.minHeight).toBe("");
  });

  it("collapses and reserves the expanded height in keep-height mode", async () => {
    await render(<CollapsibleHarness collapseMode="keep-height" />);
    expect(latest?.collapsed).toBe(true);
    expect(latest?.morph).toBeDefined();
    expect(Object.keys(latest?.formHandlers ?? {})).toEqual(["onFocus", "onBlur", "onMouseDown"]);
    expect(form().style.minHeight).toBe("100px");
  });

  it("stops reserving the height when an empty chat becomes a conversation", async () => {
    const screen = await render(<CollapsibleHarness collapseMode="keep-height" />);
    expect(form().style.minHeight).toBe("100px");
    await screen.rerender(<CollapsibleHarness collapseMode="fit" />);
    expect(latest?.collapsed).toBe(true);
    expect(form().style.minHeight).toBe("");
  });

  it("stays open until release when a press closes the menu holding it open", async () => {
    const screen = await render(<CollapsibleHarness collapseMode="fit" menuOpen />);
    expect(latest?.collapsed).toBe(false);
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await screen.rerender(<CollapsibleHarness collapseMode="fit" />);
    expect(latest?.collapsed).toBe(false);
    document.body.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    await vi.waitFor(() => expect(latest?.collapsed).toBe(true));
  });

  it.each([
    ["a native menu", () => document.body.dispatchEvent(new Event("contextmenu"))],
    ["a window switch", () => window.dispatchEvent(new Event("blur"))],
  ])("collapses when %s swallows the release", async (_name, interrupt) => {
    const screen = await render(<CollapsibleHarness collapseMode="fit" menuOpen />);
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await screen.rerender(<CollapsibleHarness collapseMode="fit" />);
    // Focus moving within the page is not a window switch.
    form().dispatchEvent(new FocusEvent("blur"));
    await new Promise((resolve) => window.setTimeout(resolve, 20));
    expect(latest?.collapsed).toBe(false);
    interrupt();
    await vi.waitFor(() => expect(latest?.collapsed).toBe(true));
  });

  it("does not hold the composer open for a secondary press", async () => {
    const screen = await render(<CollapsibleHarness collapseMode="fit" menuOpen />);
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 2 }));
    await screen.rerender(<CollapsibleHarness collapseMode="fit" />);
    expect(latest?.collapsed).toBe(true);
  });
});

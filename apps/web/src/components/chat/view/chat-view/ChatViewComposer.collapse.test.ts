import { describe, expect, it } from "vitest";

import {
  type ComposerCollapseInput,
  isComposerTurnActiveForCollapse,
  shouldCollapseComposer,
} from "./ChatViewComposer.collapse";

const idle: ComposerCollapseInput = {
  engaged: false,
  wraps: false,
  prompt: "",
  attachmentCount: 0,
  hasReplyTarget: false,
  shellMode: false,
  pendingApproval: false,
  planFollowUp: false,
  queuedPromptCount: 0,
  turnActive: false,
  sendBusy: false,
  voiceActive: false,
  dragOver: false,
  menuOpen: false,
};

describe("shouldCollapseComposer", () => {
  it("collapses an idle, empty, unfocused composer", () => {
    expect(shouldCollapseComposer(idle)).toBe(true);
  });

  it.each(["draft", " "])("keeps a single line compact: %j", (prompt) => {
    expect(shouldCollapseComposer({ ...idle, prompt })).toBe(true);
  });

  it.each<[string, Partial<ComposerCollapseInput>]>([
    ["explicitly expanded", { engaged: true }],
    ["natural wrap", { wraps: true }],
    ["explicit newline", { prompt: "hello\n" }],
    ["attachments or context chips", { attachmentCount: 1 }],
    ["a reply target", { hasReplyTarget: true }],
    ["shell mode", { shellMode: true }],
    ["a pending approval", { pendingApproval: true }],
    ["a plan follow-up", { planFollowUp: true }],
    ["queued messages", { queuedPromptCount: 1 }],
    ["a running turn or background work", { turnActive: true }],
    ["a busy send or worktree preparation", { sendBusy: true }],
    ["active voice dictation", { voiceActive: true }],
    ["a drag over the composer", { dragOver: true }],
    ["an open agent or skill menu", { menuOpen: true }],
  ])("stays expanded with %s", (_label, override) => {
    expect(shouldCollapseComposer({ ...idle, ...override })).toBe(false);
  });
});

describe("isComposerTurnActiveForCollapse", () => {
  const base = { defaultComposerState: false, questionPending: false, hasBackgroundWork: false };

  it("is inactive in the default composer state", () => {
    expect(isComposerTurnActiveForCollapse({ ...base, defaultComposerState: true })).toBe(false);
  });

  it("is active for a running turn without a pending question", () => {
    expect(isComposerTurnActiveForCollapse(base)).toBe(true);
  });

  it("lets the composer collapse while a turn only waits for a question's answer", () => {
    expect(isComposerTurnActiveForCollapse({ ...base, questionPending: true })).toBe(false);
  });

  it("stays active for background work even while a question is pending", () => {
    expect(
      isComposerTurnActiveForCollapse({ ...base, questionPending: true, hasBackgroundWork: true }),
    ).toBe(true);
  });
});

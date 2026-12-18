import { describe, expect, it } from "vitest";

import { type ComposerCollapseInput, shouldCollapseComposer } from "./ChatViewComposer.collapse";

const idle: ComposerCollapseInput = {
  engaged: false,
  prompt: "",
  attachmentCount: 0,
  hasReplyTarget: false,
  shellMode: false,
  pendingApproval: false,
  pendingUserInput: false,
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

  it.each<[string, Partial<ComposerCollapseInput>]>([
    ["focused or explicitly expanded", { engaged: true }],
    ["draft text", { prompt: "draft" }],
    ["whitespace-only draft", { prompt: " " }],
    ["attachments or context chips", { attachmentCount: 1 }],
    ["a reply target", { hasReplyTarget: true }],
    ["shell mode", { shellMode: true }],
    ["a pending approval", { pendingApproval: true }],
    ["a pending user-input question", { pendingUserInput: true }],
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

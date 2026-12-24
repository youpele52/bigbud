import { describe, expect, it } from "vitest";
import { chatComposerPlaceholder } from "./ChatViewComposer.placeholder";

const idle = {
  shellMode: false,
  hasPendingRequest: false,
  planFeedback: false,
  disconnected: false,
};

describe("chatComposerPlaceholder", () => {
  it("prefers shell, pending, plan and disconnected prompts in that order", () => {
    expect(chatComposerPlaceholder({ ...idle, shellMode: true, hasPendingRequest: true })).toBe(
      "Enter shell command",
    );
    expect(chatComposerPlaceholder({ ...idle, hasPendingRequest: true, planFeedback: true })).toBe(
      "Write a chat message to queue",
    );
    expect(chatComposerPlaceholder({ ...idle, planFeedback: true, disconnected: true })).toBe(
      "Add feedback to refine the plan, or leave this blank to implement it",
    );
    expect(chatComposerPlaceholder({ ...idle, disconnected: true })).toBe(
      "What are we working on?",
    );
    expect(chatComposerPlaceholder(idle)).toBe(
      "Ask anything, @tag files/folders, or use / to show available commands",
    );
  });
});

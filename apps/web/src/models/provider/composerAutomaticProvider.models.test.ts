import { describe, expect, it } from "vitest";

import {
  nextPinnedComposerProvider,
  resolveAutomaticComposerProvider,
} from "./composerAutomaticProvider.models";

describe("automatic composer provider pinning", () => {
  it("follows the live ranking while the draft is empty", () => {
    const pinned = nextPinnedComposerProvider({
      pinned: null,
      live: "cursor",
      threadId: "a",
      hasDraftContent: false,
    });
    expect(pinned).toBeNull();
    expect(resolveAutomaticComposerProvider("claudeAgent", pinned, "a")).toBe("claudeAgent");
  });

  it("keeps the provider once the user starts writing, even if a better one loads", () => {
    const pinned = nextPinnedComposerProvider({
      pinned: null,
      live: "cursor",
      threadId: "a",
      hasDraftContent: true,
    });
    expect(pinned).toEqual({ threadId: "a", provider: "cursor" });
    const later = nextPinnedComposerProvider({
      pinned,
      live: "claudeAgent",
      threadId: "a",
      hasDraftContent: false,
    });
    expect(later).toBe(pinned);
    expect(resolveAutomaticComposerProvider("claudeAgent", later, "a")).toBe("cursor");
  });

  it("drops another draft's pin and starts fresh", () => {
    const pinned = { threadId: "a", provider: "cursor" as const };
    expect(resolveAutomaticComposerProvider("claudeAgent", pinned, "b")).toBe("claudeAgent");
    expect(
      nextPinnedComposerProvider({ pinned, live: "codex", threadId: "b", hasDraftContent: false }),
    ).toBeNull();
    expect(
      nextPinnedComposerProvider({ pinned, live: "codex", threadId: "b", hasDraftContent: true }),
    ).toEqual({ threadId: "b", provider: "codex" });
  });

  it("does not pin when nothing could be picked", () => {
    expect(
      nextPinnedComposerProvider({
        pinned: null,
        live: null,
        threadId: "a",
        hasDraftContent: true,
      }),
    ).toBeNull();
  });
});

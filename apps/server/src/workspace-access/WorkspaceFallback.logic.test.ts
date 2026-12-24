import { describe, expect, it } from "vitest";

import {
  fallbackNotice,
  fallbackTitle,
  planWorkspaceFallback,
  tooManyNotice,
  WORKSPACE_FALLBACK_LIMIT,
} from "./WorkspaceFallback.logic.ts";
import { interpretWorkspaceRequest } from "./WorkspaceTaskIntent.ts";

const plan = (text: string) =>
  planWorkspaceFallback(
    text,
    interpretWorkspaceRequest({
      threadId: "thread",
      turnSequence: 2,
      messageId: "message",
      commandId: "client-submit",
      sourceSequence: 1,
      text,
    }),
  );

describe("planWorkspaceFallback", () => {
  it("passes the user's own words for one named project", () => {
    expect(plan("Fix the editor in Wordsmith")).toEqual({
      kind: "targets",
      targets: [{ literal: "Wordsmith", task: "Fix the editor in Wordsmith" }],
    });
  });

  it("splits a request across projects by clause", () => {
    expect(plan("Fix the editor in Alpha, then review the tests in Beta")).toEqual({
      kind: "targets",
      targets: [
        { literal: "Alpha", task: "Fix the editor in Alpha" },
        { literal: "Beta", task: "review the tests in Beta" },
      ],
    });
  });

  it.each([
    ["an opt-out", "Fix the editor in Wordsmith directly"],
    ["an in-thread opt-out", "Fix the editor in Wordsmith in this thread"],
    ["a no-thread opt-out", "Fix the editor in Wordsmith, don't create a thread"],
    ["a transfer", "copy a.txt in Wordsmith to b.txt in Other"],
    ["a path", "Fix the editor in ~/code/wordsmith"],
    ["another host", "Fix the editor in Wordsmith on build-box"],
    ["no request", "what is the weather"],
    ["an ambiguous request", "Fix the bug in Alpha and fix the bug in Beta"],
  ])("keeps today's behavior for %s", (_label, text) => {
    expect(plan(text)).toEqual({ kind: "none" });
  });

  it("returns every named project so the caller can resolve them before the limit", () => {
    const names = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"];
    expect(names.length).toBeGreaterThan(WORKSPACE_FALLBACK_LIMIT);
    const text = names
      .map((name, index) =>
        index % 2 ? `review the tests in ${name}` : `fix the editor in ${name}`,
      )
      .join(", ");
    const result = plan(text);
    expect(result.kind === "targets" && result.targets.map((t) => t.literal)).toEqual(names);
    expect(tooManyNotice(names)).toContain("Nothing was started");
  });
});

describe("fallback notices", () => {
  it("names each started thread and each failure with its reason", () => {
    const notice = fallbackNotice(
      "platform-unsupported",
      [{ projectTitle: "Alpha", childThreadId: "child-1", title: "Fix it", replayed: false }],
      ["Beta"],
    );
    expect(notice).toContain("isn't supported on this computer yet");
    expect(notice).toContain('- "Alpha": thread "Fix it" (child-1)');
    expect(notice).toContain('No thread could be started for "Beta"');
  });

  it("caps titles at 80 characters on one line", () => {
    const title = fallbackTitle(`Fix\n${"x".repeat(200)}`);
    expect(title).toHaveLength(80);
    expect(title).not.toContain("\n");
    expect(title.endsWith("…")).toBe(true);
  });
});

import { describe, expect, it } from "vitest";

import { describeSlowRequests } from "./SlowRpcAckToastCoordinator.logic";

const describeTags = (...tags: string[]) => describeSlowRequests(tags.map((tag) => ({ tag })));

describe("describeSlowRequests", () => {
  it("names one slow git check and points at the remote", () => {
    expect(describeTags("git.refreshStatus", "git.refreshStatus")).toEqual({
      title: "Checking git status is taking longer than usual",
      description: "The git remote may be slow or unreachable.",
      waitsOnGitRemote: true,
    });
  });

  it("lists different requests and caps the list", () => {
    expect(describeTags("git.refreshStatus", "git.listBranches")).toMatchObject({
      description:
        "Checking git status and loading branches. bigbud is still waiting for an answer.",
      waitsOnGitRemote: false,
    });
    expect(
      describeTags("git.fetch", "server.refreshProviders", "terminal.open", "notes.list")
        .description,
    ).toContain("Fetching from git, checking providers and 2 more.");
  });

  it("falls back to the area, then to a neutral label, never the raw name", () => {
    expect(describeTags("worktrees.list").title).toBe(
      "Working with worktrees is taking longer than usual",
    );
    expect(describeTags("server.somethingNew").title).toBe(
      "A background request is taking longer than usual",
    );
  });
});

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

  it.each([
    ["projects.writeFile", "Working with project files"],
    ["projects.createDirectory", "Working with project files"],
    ["projects.deleteEntry", "Working with project files"],
    ["orchestration.startThreadBranch", "Working with chats"],
    ["orchestration.workspaceAccess.revoke", "Working with chats"],
    ["transfers.cancel", "Working with file transfers"],
    ["transfers.clearHistory", "Working with file transfers"],
  ])("does not describe the change %s as a read or a transfer", (tag, label) => {
    expect(describeTags(tag).title).toBe(`${label} is taking longer than usual`);
  });

  it("does not describe project lookups as chat work", () => {
    expect(
      describeTags(
        "orchestration.getStartupProjectCatalog",
        "orchestration.getProjectWorktreePaths",
      ).description,
    ).toContain("Loading projects and loading worktrees.");
  });
});

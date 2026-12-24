import type { GitStatusResult } from "@bigbud/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { GitPanelSyncControl } from "./GitPanelSyncControl";

function status(overrides: Partial<GitStatusResult> = {}): GitStatusResult {
  return {
    isRepo: true,
    hasOriginRemote: true,
    isDefaultBranch: false,
    branch: "dev",
    hasWorkingTreeChanges: false,
    workingTree: { files: [], insertions: 0, deletions: 0 },
    hasUpstream: true,
    aheadCount: 0,
    behindCount: 0,
    pr: null,
    ...overrides,
  };
}

function markup(gitStatus: GitStatusResult | null, gitStatusError?: string) {
  const queryClient = new QueryClient();
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <GitPanelSyncControl
        cwd="/repo"
        gitStatus={gitStatus}
        {...(gitStatusError !== undefined ? { gitStatusError } : {})}
      />
    </QueryClientProvider>,
  );
}

describe("GitPanelSyncControl", () => {
  it("shows Pull when the branch is behind", () => {
    const output = markup(status({ behindCount: 2 }));

    expect(output).toContain('aria-label="Pull 2 commits"');
    expect(output).toContain(">Pull (2)</span>");
    expect(output).not.toContain("Push");
  });

  it("shows Pull before Push when the branch has diverged", () => {
    const output = markup(status({ aheadCount: 3, behindCount: 2 }));

    expect(output.indexOf("Pull 2 commits")).toBeLessThan(output.indexOf("Push 3 commits"));
    expect(output).toContain(">Pull (2)</span>");
    expect(output).toContain(">Push (3)</span>");
    expect(output).not.toContain("Push origin");
    expect(output).toContain('title="Push 3 commits"');
    expect(output).not.toContain("Push 3 commits — Review this Git issue");
    expect(output).not.toContain("rounded-full bg-accent");
  });

  it("shows a confirmed fetch time and hides unavailable timestamps", () => {
    expect(markup(status())).toContain("Last fetch unknown");
    expect(markup(status({ lastFetchAt: null }))).toContain("Last fetch unknown");
    expect(markup(status({ lastFetchAt: "invalid" }))).toContain("Last fetch unknown");
    expect(markup(status({ lastFetchAt: new Date().toISOString() }), "disconnected")).not.toContain(
      "Last fetch",
    );
    expect(markup(status({ lastFetchAt: new Date().toISOString() }))).toContain(
      "Last fetch just now",
    );
    const output = markup(
      status({ aheadCount: 47, lastFetchAt: new Date(Date.now() - 10_000).toISOString() }),
    );
    expect(output).toContain("Last fetch 10s");
    expect(output).toContain('title="Push 47 commits"');
    expect(output).not.toContain("47 ahead ·");
    expect(output).not.toContain("Last observed fetch");
    expect(output).not.toContain("10s ago");
  });

  it("mutes a recently synced branch without disabling manual fetch", () => {
    const output = markup(status({ lastFetchAt: new Date(Date.now() - 10_000).toISOString() }));
    expect(output).toContain("Last fetch 10s");
    expect(output).not.toContain("Up to date");
    expect(output).not.toContain("10s ago");
    expect(output).toContain('aria-label="Fetch"');
    expect(output).toContain("text-muted-foreground hover:text-foreground");
    expect(output).not.toContain("disabled=");
  });

  it("does not imply sync from stale, missing or unrelated fetch evidence", () => {
    const lastFetchAt = new Date().toISOString();
    for (const overrides of [
      { hasUpstream: false },
      { hasOriginRemote: false },
      { branch: null },
      { aheadCount: 1 },
      { behindCount: 1 },
      { lastFetchAt: new Date(Date.now() - 65_000).toISOString() },
      { lastFetchAt: "invalid" },
    ]) {
      const output = markup(status({ lastFetchAt, ...overrides }));
      expect(output).not.toContain("text-muted-foreground hover:text-foreground");
    }
    expect(markup(status())).toContain("Last fetch unknown");
    expect(markup(status({ lastFetchAt }), "offline")).not.toContain("Last fetch");
  });

  it("shows Fetch when there are no directional commits", () => {
    expect(markup(status())).toContain("Fetch");
  });

  it("keeps a blocked Pull visible for dirty worktrees", () => {
    const output = markup(status({ behindCount: 1, hasWorkingTreeChanges: true }));

    expect(output).toContain("Pull 1 commit");
  });

  it("exposes investigation recovery when initial status is unavailable", () => {
    const output = markup(null, "Remote Git transport disconnected.");

    expect(output).toContain("Investigate Git status");
    expect(output).not.toContain("Last fetch");
  });
});

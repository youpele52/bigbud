import "../../index.css";
import { ProjectId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { GitCommitSummary, GitStatusResult } from "@bigbud/contracts";
import type { WorktreeInventory } from "@bigbud/contracts/workspace/worktrees.ts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { resetComposerDraftStore } from "~/stores/composer/composer.store.test.utils";
import { useComposerDraftStore } from "~/stores/composer/composer.store";
import { useGitPanelViewStore } from "~/stores/git/gitPanelView.store";
import { useStore } from "~/stores/main";
import { makeThread } from "~/stores/main/main.store.test.helpers";

interface GitWorktreeFixture {
  checkoutPath: string;
  repository: string;
  worktrees: Array<{
    path: string;
    name: string;
    branch: string;
    head: string;
    main: boolean;
  }>;
  repositories: Record<string, { status: GitStatusResult; commits: GitCommitSummary[] }>;
}

const checkoutPath = "/repo/bigbud";
const worktrees = [
  { path: checkoutPath, name: "bigbud", branch: "dev", head: "abc1234", main: true },
  {
    path: `${checkoutPath}-dummy`,
    name: "bigbud-dummy",
    branch: "dummy",
    head: "def5678",
    main: false,
  },
];
const fixture: GitWorktreeFixture = {
  checkoutPath,
  repository: `${checkoutPath}/.git`,
  worktrees,
  repositories: Object.fromEntries(
    worktrees.map(({ path, branch, head, main }) => [
      path,
      {
        status: {
          isRepo: true,
          hasOriginRemote: false,
          isDefaultBranch: false,
          branch,
          hasWorkingTreeChanges: main,
          workingTree: {
            files: main ? [{ path: "dev-only.ts", insertions: 1, deletions: 0 }] : [],
            insertions: Number(main),
            deletions: 0,
          },
          hasUpstream: false,
          aheadCount: 0,
          behindCount: 0,
          pr: null,
        },
        commits: [
          {
            sha: head,
            shortSha: head,
            subject: `Latest commit on ${branch}`,
            authors: [],
            authoredAt: "2026-12-08T00:00:00.000Z",
            isPushed: false,
            tags: [],
          },
        ],
      } satisfies GitWorktreeFixture["repositories"][string],
    ]),
  ),
};
const repositoryByBranch = new Map(
  fixture.worktrees.map((worktree) => [worktree.branch, worktree]),
);
const dev = repositoryByBranch.get("dev");
const dummy = repositoryByBranch.get("dummy");
if (!dev || !dummy) throw new Error("The Git fixture must contain actual dev and dummy worktrees.");

const api = vi.hoisted(() => ({
  git: {
    refreshStatus: vi.fn(),
    listCommits: vi.fn(),
    readWorkingTreeDiff: vi.fn(),
  },
  worktrees: { list: vi.fn(), select: vi.fn() },
  orchestration: { dispatchCommand: vi.fn() },
}));
vi.mock("~/rpc/nativeApi", () => ({
  readNativeApi: () => api,
  ensureNativeApi: () => api,
}));

import { GitPanelContent } from "./GitPanel";

const projectId = ProjectId.makeUnsafe("round-trip-project");
const threadId = ThreadId.makeUnsafe("round-trip-live-thread");

function actualInventory(selectedPath?: string): WorktreeInventory {
  return {
    repository: fixture.repository,
    checkoutPath: fixture.checkoutPath,
    linkedCount: fixture.worktrees.length,
    local: true,
    revision: 1,
    ...(selectedPath ? { selectedPath } : {}),
    entries: fixture.worktrees.map((worktree) => ({
      ...worktree,
      identity: `git-fixture:${worktree.head}:${worktree.path}`,
      bare: false,
      locked: null,
      prunable: null,
    })),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetComposerDraftStore();
  useGitPanelViewStore.getState().setActiveView("changes");
  useStore.setState({
    ...useStore.getInitialState(),
    projects: [
      {
        id: projectId,
        name: "Round-trip repository",
        cwd: fixture.checkoutPath,
        defaultModelSelection: null,
        scripts: [],
      },
    ],
    threads: [
      makeThread({
        id: threadId,
        projectId,
        branch: dev.branch,
        worktreePath: null,
        session: {
          provider: "codex",
          status: "running",
          orchestrationStatus: "running",
          createdAt: "2026-12-08T00:00:00.000Z",
          updatedAt: "2026-12-08T00:00:00.000Z",
        },
      }),
    ],
  });
  api.worktrees.list.mockImplementation(async (input: { selectedPath?: string }) =>
    actualInventory(input.selectedPath),
  );
  api.git.refreshStatus.mockImplementation(async ({ cwd }: { cwd: string }) => {
    const result = fixture.repositories[cwd]?.status;
    if (!result) throw new Error(`No Git status fixture for ${cwd}`);
    return result;
  });
  api.git.listCommits.mockImplementation(async ({ cwd }: { cwd: string }) => {
    const result = fixture.repositories[cwd]?.commits;
    if (!result) throw new Error(`No Git history fixture for ${cwd}`);
    return { commits: result, nextCursor: null };
  });
  api.git.readWorkingTreeDiff.mockResolvedValue({ diff: "" });
});

afterEach(() => {
  resetComposerDraftStore();
  useGitPanelViewStore.getState().setActiveView("changes");
});

it("recovers after the missing checkout reports non-repo before inventory resolves", async () => {
  const removed = "/repo/removed";
  useComposerDraftStore.getState().setNextTurnWorkspace(threadId, {
    cwd: removed,
    name: "removed",
    branch: "gone",
    identity: "old",
    repository: fixture.repository,
    executionTargetId: "local",
  });
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  api.worktrees.list.mockImplementation(async ({ selectedPath }: { selectedPath?: string }) => {
    await wait;
    return { ...actualInventory(selectedPath), selectedPathMissing: selectedPath === removed };
  });
  api.git.refreshStatus.mockImplementation(async ({ cwd }: { cwd: string }) =>
    cwd === removed
      ? { ...fixture.repositories[fixture.checkoutPath]!.status, isRepo: false }
      : fixture.repositories[cwd]!.status,
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const mounted = await render(
    <QueryClientProvider client={client}>
      <GitPanelContent activeThreadId={threadId} />
    </QueryClientProvider>,
  );
  try {
    await expect.element(page.getByTestId("git-panel-not-repo")).toBeVisible();
    release();
    await expect.element(page.getByRole("button", { name: "dev", exact: true })).toBeVisible();
    expect(useComposerDraftStore.getState().nextTurnWorkspaceByThreadId[threadId]?.cwd).toBe(
      fixture.checkoutPath,
    );
    expect(api.orchestration.dispatchCommand).not.toHaveBeenCalled();
  } finally {
    release();
    await mounted.unmount();
    client.clear();
  }
});

async function switchTo(branch: "dev" | "dummy") {
  const target = branch === "dev" ? dev : dummy;
  if (!target) throw new Error(`Missing ${branch} worktree in the Git fixture.`);
  await page.getByRole("button", { name: /^Worktree:/ }).click();
  await page.getByText(branch, { exact: true }).hover();
  await page.getByRole("menuitem", { name: "Switch", exact: true }).click();
  await vi.waitFor(() =>
    expect(useComposerDraftStore.getState().nextTurnWorkspaceByThreadId[threadId]).toMatchObject({
      cwd: target.path,
      branch,
      executionTargetId: "local",
    }),
  );
}

it("switches dev → dummy → dev in a running chat without sending to its provider", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const mounted = await render(
    <QueryClientProvider client={client}>
      <div style={{ width: 900, height: 600 }}>
        <GitPanelContent activeThreadId={threadId} />
      </div>
    </QueryClientProvider>,
  );
  try {
    await expect.element(page.getByRole("button", { name: "dev", exact: true })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /^Worktree: Main checkout$/ }))
      .toBeVisible();

    await switchTo("dummy");
    await expect.element(page.getByRole("button", { name: "dummy", exact: true })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /^Worktree: bigbud-dummy$/ }))
      .toBeVisible();
    await vi.waitFor(() =>
      expect(api.git.refreshStatus.mock.calls.map(([input]) => input.cwd)).toContain(dummy.path),
    );
    await page.getByRole("button", { name: "History" }).click();
    const dummyHead = fixture.repositories[dummy.path]!.commits[0]!;
    await expect.element(page.getByText(dummyHead.subject, { exact: true })).toBeVisible();
    expect(api.git.listCommits.mock.calls.map(([input]) => input.cwd)).toContain(dummy.path);

    await switchTo("dev");
    await expect.element(page.getByRole("button", { name: "dev", exact: true })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /^Worktree: Main checkout$/ }))
      .toBeVisible();
    await vi.waitFor(() =>
      expect(api.git.refreshStatus.mock.calls.map(([input]) => input.cwd)).toContain(dev.path),
    );
    const devHead = fixture.repositories[dev.path]!.commits[0]!;
    await expect.element(page.getByText(devHead.subject, { exact: true })).toBeVisible();
    expect(api.git.listCommits.mock.calls.map(([input]) => input.cwd)).toContain(dev.path);

    expect(api.worktrees.select).not.toHaveBeenCalled();
    expect(api.orchestration.dispatchCommand).not.toHaveBeenCalled();
    expect(fixture.repositories[dev.path]!.status.branch).toBe("dev");
    expect(fixture.repositories[dummy.path]!.status.branch).toBe("dummy");
  } finally {
    await mounted.unmount();
    client.clear();
  }
});

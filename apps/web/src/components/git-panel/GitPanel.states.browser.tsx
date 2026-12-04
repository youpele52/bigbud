import "../../index.css";
import { ProjectId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { useComposerDraftStore } from "~/stores/composer/composer.store";
import { resetComposerDraftStore } from "~/stores/composer/composer.store.test.utils";
import { useStore } from "~/stores/main";
import { useGitPanelViewStore } from "~/stores/git/gitPanelView.store";

const state = vi.hoisted(() => ({
  status: null as Promise<unknown> | null,
  api: {
    git: { refreshStatus: vi.fn(), listBranches: vi.fn() },
    worktrees: { list: vi.fn() },
    orchestration: { dispatchCommand: vi.fn() },
  },
}));
vi.mock("~/hooks/useResolvedGitWorkspace", () => ({
  useResolvedGitWorkspace: () => ({
    cwd: "/repo",
    executionTargetId: "local",
    project: { id: "project", name: "Project" },
  }),
}));
vi.mock("~/rpc/nativeApi", () => ({
  readNativeApi: () => state.api,
  ensureNativeApi: () => state.api,
}));
vi.mock("./GitPanelChanges", () => ({ GitPanelChanges: () => <div>Loaded changes</div> }));
vi.mock("./GitPanelHistory", () => ({ GitPanelHistory: () => <div>Loaded history</div> }));
import { GitPanelContent } from "./GitPanel";

const projectId = ProjectId.makeUnsafe("project");
const threadId = ThreadId.makeUnsafe("panel-thread");
const status = {
  isRepo: true,
  branch: "main",
  hasWorkingTreeChanges: false,
  workingTree: { files: [], insertions: 0, deletions: 0 },
  hasOriginRemote: true,
  isDefaultBranch: true,
  hasUpstream: true,
  aheadCount: 0,
  behindCount: 0,
  pr: null,
};
const inventory = {
  repository: "/repo/.git",
  checkoutPath: "/repo",
  linkedCount: 1,
  local: true,
  revision: 1,
  entries: [
    { path: "/repo", name: "repo", branch: "main", identity: "1:1", main: true },
    { path: "/trees/A", name: "A", branch: "feature", identity: "1:2", main: false },
  ].map((entry) =>
    Object.assign(entry, { head: "abc", bare: false, locked: null, prunable: null }),
  ),
};

beforeEach(() => {
  vi.clearAllMocks();
  useGitPanelViewStore.getState().setActiveView("changes");
  resetComposerDraftStore();
  useStore.setState({
    ...useStore.getInitialState(),
    projects: [
      { id: projectId, name: "Project", cwd: "/repo", defaultModelSelection: null, scripts: [] },
    ],
  });
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(projectId, threadId, { branch: "main", envMode: "local" });
  state.api.worktrees.list.mockResolvedValue(inventory);
  state.api.git.listBranches.mockResolvedValue({
    branches: [],
    isRepo: true,
    hasOriginRemote: true,
    nextCursor: null,
    totalCount: 0,
  });
  state.api.git.refreshStatus.mockImplementation(() => state.status);
});

it("preserves real linked-worktree field geometry while the workspace status loads", async () => {
  let finish!: (value: unknown) => void;
  state.status = new Promise((resolve) => {
    finish = resolve;
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    const screen = await render(
      <QueryClientProvider client={client}>
        <div style={{ width: 900, height: 600 }}>
          <GitPanelContent activeThreadId={threadId} />
        </div>
      </QueryClientProvider>,
    );
    await expect.element(screen.getByRole("status")).toBeVisible();
    await expect.element(screen.getByText("Current worktree")).toBeVisible();
    const field = () =>
      screen.getByText("Current worktree").element().parentElement!.getBoundingClientRect();
    const before = field();
    expect(page.getByRole("button", { name: /^Worktree:/ }).elements()).toHaveLength(0);
    expect(page.getByRole("button", { name: "Fetch" }).elements()).toHaveLength(0);
    finish(status);
    await expect.element(screen.getByText("Loaded changes")).toBeVisible();
    await expect.element(page.getByRole("button", { name: /^Worktree:/ })).toBeVisible();
    const after = field();
    expect([after.x, after.y, after.width, after.height]).toEqual([
      before.x,
      before.y,
      before.width,
      before.height,
    ]);
  } finally {
    finish(status);
    client.clear();
  }
});

it("keeps the real narrow overflow picker available without stale worktree actions", async () => {
  let finish!: (value: unknown) => void;
  state.status = new Promise((resolve) => {
    finish = resolve;
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    const screen = await render(
      <QueryClientProvider client={client}>
        <div style={{ width: 400, height: 600 }}>
          <GitPanelContent activeThreadId={threadId} />
        </div>
      </QueryClientProvider>,
    );
    await expect.element(screen.getByRole("status")).toBeVisible();
    await expect.element(screen.getByText("Current worktree")).toBeInTheDocument();
    const header = () =>
      screen.getByText("Current branch").element().closest(".border-b")!.getBoundingClientRect();
    const before = header();
    await screen.getByRole("button", { name: "More repository and worktree options" }).click();
    await expect.element(page.getByRole("button", { name: "Switch Git repository" })).toBeVisible();
    expect(page.getByRole("button", { name: /^Worktree:/ }).elements()).toHaveLength(0);
    await screen.getByRole("button", { name: "More repository and worktree options" }).click();
    finish(status);
    await expect.element(screen.getByText("Loaded changes")).toBeVisible();
    const after = header();
    expect([after.x, after.y, after.width, after.height]).toEqual([
      before.x,
      before.y,
      before.width,
      before.height,
    ]);
    await screen.getByRole("button", { name: "More repository and worktree options" }).click();
    await expect.element(page.getByRole("button", { name: /^Worktree:/ })).toBeVisible();
  } finally {
    finish(status);
    client.clear();
  }
});

it.each([400, 550, 900].flatMap((width) => [false, true].map((linked) => ({ width, linked }))))(
  "keeps Git usable while inventory is pending at $width px (linked: $linked)",
  async ({ width, linked }) => {
    let finishInventory!: (value: typeof inventory) => void;
    state.status = Promise.resolve(status);
    state.api.worktrees.list.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishInventory = resolve;
        }),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      const screen = await render(
        <QueryClientProvider client={client}>
          <div style={{ width, height: 600 }}>
            <GitPanelContent activeThreadId={threadId} />
          </div>
        </QueryClientProvider>,
      );
      await expect.element(screen.getByText("Loaded changes")).toBeVisible();
      await expect.element(screen.getByText("Current branch")).toBeVisible();
      await expect.element(screen.getByText("Current worktree")).not.toBeInTheDocument();
      await screen.getByRole("button", { name: "History" }).click();
      await expect.element(screen.getByText("Loaded history")).toBeVisible();
      finishInventory({ ...inventory, linkedCount: linked ? 1 : 0 });
      if (linked) {
        await expect.element(screen.getByText("Current worktree")).toBeInTheDocument();
        if (width < 600)
          await screen
            .getByRole("button", { name: "More repository and worktree options" })
            .click();
        await expect.element(page.getByRole("button", { name: /^Worktree:/ })).toBeVisible();
      } else {
        await vi.waitFor(() =>
          expect(client.getQueryData(["worktrees", "local", "/repo", null])).toMatchObject({
            linkedCount: 0,
          }),
        );
        await expect.element(screen.getByText("Current worktree")).not.toBeInTheDocument();
      }
      await expect.element(screen.getByText("Loaded history")).toBeVisible();
    } finally {
      finishInventory(inventory);
      client.clear();
    }
  },
);

it("uses cached empty inventory without reserving a worktree slot", async () => {
  let finish!: (value: unknown) => void;
  state.status = new Promise((resolve) => {
    finish = resolve;
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["worktrees", "local", "/repo", null], { ...inventory, linkedCount: 0 });
  try {
    const screen = await render(
      <QueryClientProvider client={client}>
        <div style={{ width: 550, height: 600 }}>
          <GitPanelContent activeThreadId={threadId} />
        </div>
      </QueryClientProvider>,
    );
    await expect.element(screen.getByRole("status")).toBeVisible();
    await expect.element(screen.getByText("Current worktree")).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "More repository and worktree options" }))
      .not.toBeInTheDocument();
    finish(status);
    await expect.element(screen.getByText("Loaded changes")).toBeVisible();
    await expect.element(screen.getByText("Current worktree")).not.toBeInTheDocument();
  } finally {
    finish(status);
    client.clear();
  }
});

it("keeps changes and history usable when worktree inventory fails", async () => {
  state.status = Promise.resolve(status);
  state.api.worktrees.list.mockReset().mockRejectedValue(new Error("offline"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    const screen = await render(
      <QueryClientProvider client={client}>
        <div style={{ width: 900, height: 600 }}>
          <GitPanelContent activeThreadId={threadId} />
        </div>
      </QueryClientProvider>,
    );
    await expect.element(screen.getByText("Loaded changes")).toBeVisible();
    await expect.element(screen.getByText(/Worktree inventory is unavailable/)).toBeVisible();
    await screen.getByRole("button", { name: "History" }).click();
    await expect.element(screen.getByText("Loaded history")).toBeVisible();
    await expect.element(screen.getByText("Current worktree")).not.toBeInTheDocument();
  } finally {
    client.clear();
  }
});

it("keeps the repository picker for an unresolved thread through a status error", async () => {
  let fail!: (reason: Error) => void;
  state.status = new Promise((_, reject) => {
    fail = reject;
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    const screen = await render(
      <QueryClientProvider client={client}>
        <div style={{ width: 900, height: 600 }}>
          <GitPanelContent activeThreadId={ThreadId.makeUnsafe("unresolved")} />
        </div>
      </QueryClientProvider>,
    );
    await expect.element(screen.getByRole("status")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Switch Git repository" }))
      .toBeVisible();
    fail(new Error("status unavailable"));
    await expect.element(screen.getByText(/Failed to load Git state/)).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Switch Git repository" }))
      .toBeVisible();
  } finally {
    fail(new Error("cleanup"));
    client.clear();
  }
});

it.each(["nonrepo", "error"])(
  "shows the appropriate state with cached worktrees when status resolves to %s",
  async (outcome) => {
    let finish!: (value: unknown) => void;
    let fail!: (reason: Error) => void;
    state.status = new Promise((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(["worktrees", "local", "/repo", null], inventory);
    try {
      const screen = await render(
        <QueryClientProvider client={client}>
          <div style={{ width: 900, height: 600 }}>
            <GitPanelContent activeThreadId={threadId} />
          </div>
        </QueryClientProvider>,
      );
      await expect.element(screen.getByRole("status")).toBeVisible();
      await expect.element(screen.getByText("Current worktree")).toBeVisible();
      const field = () =>
        screen.getByText("Current worktree").element().parentElement!.getBoundingClientRect();
      const before = field();
      expect(page.getByRole("button", { name: /^Worktree:/ }).elements()).toHaveLength(0);
      if (outcome === "error") fail(new Error("status unavailable"));
      else finish({ ...status, isRepo: false });
      if (outcome === "error")
        await expect.element(screen.getByText(/Failed to load Git state/)).toBeVisible();
      else {
        await expect.element(screen.getByTestId("git-panel-not-repo")).toBeVisible();
        for (const label of ["Current repository", "Current branch", "Current worktree"]) {
          expect(screen.getByText(label).elements()).toHaveLength(0);
        }
        for (const name of ["Changes", "History", "Fetch"]) {
          expect(screen.getByRole("button", { name }).elements()).toHaveLength(0);
        }
        expect(screen.getByRole("button").elements()).toHaveLength(0);
        return;
      }
      const after = field();
      expect([after.x, after.y, after.width, after.height]).toEqual([
        before.x,
        before.y,
        before.width,
        before.height,
      ]);
      expect(page.getByRole("button", { name: /^Worktree:/ }).elements()).toHaveLength(0);
    } finally {
      finish(status);
      client.clear();
    }
  },
);

it.each(["nonrepo", "error"])(
  "shows the appropriate picker state when status resolves to %s",
  async (outcome) => {
    let finish!: (value: unknown) => void;
    let fail!: (reason: Error) => void;
    state.status = new Promise((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      const screen = await render(
        <QueryClientProvider client={client}>
          <div style={{ width: 900, height: 600 }}>
            <GitPanelContent />
          </div>
        </QueryClientProvider>,
      );
      await expect.element(screen.getByRole("status")).toBeVisible();
      const field = () =>
        screen.getByText("Current repository").element().parentElement!.getBoundingClientRect();
      const before = field();
      await expect
        .element(screen.getByRole("button", { name: "Switch Git repository" }))
        .toBeVisible();
      if (outcome === "error") fail(new Error("status unavailable"));
      else finish({ ...status, isRepo: false });
      if (outcome === "error")
        await expect.element(screen.getByText(/Failed to load Git state/)).toBeVisible();
      else {
        await expect.element(screen.getByTestId("git-panel-not-repo")).toBeVisible();
        expect(screen.getByRole("button").elements()).toHaveLength(0);
        return;
      }
      const after = field();
      expect([after.x, after.y, after.width, after.height]).toEqual([
        before.x,
        before.y,
        before.width,
        before.height,
      ]);
      await expect
        .element(screen.getByRole("button", { name: "Switch Git repository" }))
        .toBeVisible();
    } finally {
      finish(status);
      client.clear();
    }
  },
);

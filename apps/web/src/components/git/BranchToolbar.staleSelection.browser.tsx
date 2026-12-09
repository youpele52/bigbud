import "../../index.css";
import { ProjectId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { WorktreeInventory } from "@bigbud/contracts/workspace/worktrees.ts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { useComposerDraftStore } from "../../stores/composer/composer.store";
import { resetComposerDraftStore } from "../../stores/composer/composer.store.test.utils";
import { useStore } from "../../stores/main";
import { makeThread } from "../../stores/main/main.store.test.helpers";

const { api } = vi.hoisted(() => ({
  api: {
    git: { refreshStatus: vi.fn(), listBranches: vi.fn(), checkout: vi.fn() },
    worktrees: { list: vi.fn(), select: vi.fn() },
    orchestration: { dispatchCommand: vi.fn() },
  },
}));
vi.mock("../../rpc/nativeApi", () => ({ readNativeApi: () => api, ensureNativeApi: () => api }));
vi.mock("../ui/toast", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("./BranchToolbarProjectMenu", () => ({ default: vi.fn(() => null) }));

import BranchToolbar from "./BranchToolbar";

const threadId = ThreadId.makeUnsafe("reopened-stale-worktree");
const projectId = ProjectId.makeUnsafe("project");
const inventory: WorktreeInventory = {
  repository: "/repo/.git",
  checkoutPath: "/repo",
  linkedCount: 0,
  local: true,
  selectedPath: "/trees/removed",
  selectedPathMissing: true,
  entries: [
    {
      path: "/repo",
      name: "repo",
      branch: "main-live",
      head: "abc",
      identity: "1:1",
      main: true,
      bare: false,
      locked: null,
      prunable: null,
    },
  ],
};

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  resetComposerDraftStore();
  useStore.setState({
    ...useStore.getInitialState(),
    projects: [
      { id: projectId, name: "Project", cwd: "/repo", defaultModelSelection: null, scripts: [] },
    ],
    threads: [
      makeThread({ id: threadId, projectId, worktreePath: "/trees/removed", branch: "gone" }),
    ],
  });
  api.worktrees.list.mockImplementation(async ({ selectedPath }: { selectedPath?: string }) => ({
    ...structuredClone(inventory),
    ...(selectedPath ? { selectedPath, selectedPathMissing: true } : {}),
  }));
  api.git.refreshStatus.mockImplementation(async ({ cwd }: { cwd: string }) => ({
    branch: cwd === "/repo" ? "main-live" : "gone",
  }));
  api.git.listBranches.mockResolvedValue({
    branches: [{ name: "main-live", current: true, isDefault: true, worktreePath: "/repo" }],
    isRepo: true,
    hasOriginRemote: false,
    nextCursor: null,
    totalCount: 1,
  });
  useComposerDraftStore.getState().setNextTurnWorkspace(threadId, {
    cwd: "/trees/removed",
    name: "removed",
    branch: "gone",
    repository: "/repo/.git",
    identity: "old-identity",
    executionTargetId: "local",
  });
});

it("repairs a rehydrated stale selection in the Git panel without the chat header", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const mounted = await render(
    <QueryClientProvider client={client}>
      <BranchToolbar
        threadId={threadId}
        envLocked={false}
        isGitRepo
        panelSync={<button>Fetch</button>}
      />
    </QueryClientProvider>,
  );
  try {
    await vi.waitFor(() =>
      expect(useComposerDraftStore.getState().nextTurnWorkspaceByThreadId[threadId]).toMatchObject({
        cwd: "/repo",
        branch: "main-live",
        identity: "1:1",
      }),
    );
    expect(api.git.refreshStatus).toHaveBeenLastCalledWith({ cwd: "/repo" });
    expect(api.worktrees.list).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: "/repo", selectedPath: "/trees/removed" }),
    );
  } finally {
    await mounted.unmount();
    client.clear();
  }
});

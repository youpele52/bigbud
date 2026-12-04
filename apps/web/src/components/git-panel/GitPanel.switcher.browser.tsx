import "../../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const calls = vi.hoisted(() => ({
  status: [] as string[],
  diff: [] as string[],
  diffPath: [] as Array<string | undefined>,
  history: [] as string[],
  waitCurrent: null as Promise<void> | null,
  waitOther: null as Promise<void> | null,
  workspaceTarget: "local",
}));
vi.mock("~/hooks/useResolvedGitWorkspace", () => ({
  useResolvedGitWorkspace: () => ({
    cwd: "/current",
    executionTargetId: calls.workspaceTarget,
    project: { id: "project-current", name: "Current" },
  }),
}));
vi.mock("~/components/project/WorkspaceKindIcon", () => ({
  WorkspaceKindIcon: ({ workspaceExecutionTargetId }: { workspaceExecutionTargetId: string }) => (
    <span data-target={workspaceExecutionTargetId}>Location</span>
  ),
}));
vi.mock("./GitPanelRepositoryPicker", () => ({
  repositoryKey: (repo: { cwd: string; executionTargetId?: string }) =>
    `${repo.executionTargetId}:${repo.cwd}`,
  GitPanelRepositoryPicker: ({ onSelect }: { onSelect: (repo: unknown) => void }) => (
    <>
      <button
        onClick={() => onSelect({ cwd: "/other", executionTargetId: "ssh:other", name: "Other" })}
      >
        Select other
      </button>
      <button
        onClick={() =>
          onSelect({
            cwd: "/local",
            executionTargetId: "local",
            name: "Current",
            projectId: "other-project",
          })
        }
      >
        Select local
      </button>
      <button
        onClick={() =>
          onSelect({
            cwd: "/root",
            executionTargetId: "local",
            name: "Current",
            projectId: "project-current",
          })
        }
      >
        Select project root
      </button>
      <button
        onClick={() =>
          onSelect({
            cwd: "/root",
            executionTargetId: "ssh:other",
            name: "Current",
            projectId: "project-current",
          })
        }
      >
        Select remote root
      </button>
    </>
  ),
}));
vi.mock("~/components/git/BranchToolbar", async () => {
  const { BranchToolbarPanelLayout } = await import("~/components/git/BranchToolbar.panel");
  return {
    default: ({
      panelRepository,
      isGitRepo,
      panelSync,
      panelBranchFallback,
    }: {
      panelRepository: React.ReactNode;
      isGitRepo: boolean;
      panelSync: React.ReactNode;
      panelBranchFallback: React.ReactNode;
    }) =>
      isGitRepo ? (
        <div>
          {panelRepository}
          <span>Workspace branch controls</span>
        </div>
      ) : (
        <BranchToolbarPanelLayout
          project={panelRepository}
          worktree={null}
          branch={panelBranchFallback}
          sync={panelSync}
        />
      ),
  };
});
vi.mock("./GitPanelSyncControl", () => ({
  GitPanelSyncControl: ({
    cwd,
    activeThreadId,
  }: {
    cwd: string;
    activeThreadId: string | null;
  }) => (
    <div>
      Sync {cwd} {activeThreadId ?? "no thread"}
    </div>
  ),
}));
vi.mock("./GitPanelChanges", () => ({
  GitPanelChanges: ({
    workspaceRoot,
    executionTargetId,
    allowFileDrag,
    selectedFilePath,
  }: {
    workspaceRoot: string;
    executionTargetId: string;
    allowFileDrag: boolean;
    selectedFilePath: string | null;
  }) => (
    <div data-drag-allowed={String(allowFileDrag)} data-selected-file={selectedFilePath}>
      Changes {executionTargetId} {workspaceRoot}
    </div>
  ),
}));
vi.mock("./GitPanelHistory", () => ({
  GitPanelHistory: ({
    workspaceRoot,
    executionTargetId,
  }: {
    workspaceRoot: string;
    executionTargetId: string;
  }) => (
    <div>
      History {executionTargetId} {workspaceRoot}
    </div>
  ),
}));
vi.mock("~/lib/gitReactQuery", () => ({
  gitStatusQueryOptions: (cwd: string, target: string) => ({
    queryKey: ["status", target, cwd],
    queryFn: async () => {
      calls.status.push(`${target}:${cwd}`);
      if (cwd === "/current" && calls.waitCurrent) await calls.waitCurrent;
      if (cwd === "/other" && calls.waitOther) await calls.waitOther;
      return {
        isRepo: true,
        branch: "main",
        hasWorkingTreeChanges: true,
        workingTree: { files: [{ path: "file" }] },
        aheadCount: 0,
        behindCount: 0,
      };
    },
  }),
  gitWorkingTreeDiffQueryOptions: ({
    cwd,
    executionTargetId,
    path,
    enabled,
  }: {
    cwd: string;
    executionTargetId: string;
    path?: string;
    enabled: boolean;
  }) => ({
    queryKey: ["diff", executionTargetId, cwd, path ?? null],
    enabled,
    queryFn: async () => {
      calls.diff.push(`${executionTargetId}:${cwd}`);
      calls.diffPath.push(path);
      return { diff: "" };
    },
  }),
  gitListCommitsInfiniteQueryOptions: ({
    cwd,
    executionTargetId,
    enabled,
  }: {
    cwd: string;
    executionTargetId: string;
    enabled: boolean;
  }) => ({
    queryKey: ["history", executionTargetId, cwd],
    enabled,
    initialPageParam: 0,
    queryFn: async () => {
      calls.history.push(`${executionTargetId}:${cwd}`);
      return { commits: [], nextCursor: null };
    },
    getNextPageParam: () => undefined,
  }),
  gitCommitDetailsQueryOptions: () => ({
    queryKey: ["details"],
    enabled: false,
    queryFn: async () => null,
  }),
}));
import { GitPanelContent } from "./GitPanel";
import { useGitPanelViewStore } from "~/stores/git/gitPanelView.store";

it("binds panel queries and controls to the selected repository without binding another thread", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const screen = await render(
    <QueryClientProvider client={client}>
      <GitPanelContent activeThreadId={"thread" as never} />
    </QueryClientProvider>,
  );
  await expect.element(screen.getByText("Workspace branch controls")).toBeVisible();
  await screen.getByRole("button", { name: "Select other" }).click();
  await expect.element(screen.getByText("Changes ssh:other /other")).toBeVisible();
  expect(
    screen.getByText("Changes ssh:other /other").element().getAttribute("data-drag-allowed"),
  ).toBe("false");
  // The Changes tab previews its first file instead of an unscoped, whole-tree diff.
  expect(
    screen.getByText("Changes ssh:other /other").element().getAttribute("data-selected-file"),
  ).toBe("file");
  await expect.element(screen.getByText("Sync /other no thread")).toBeVisible();
  await expect.element(screen.getByText("Workspace branch controls")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "History" }).click();
  await expect.element(screen.getByText("History ssh:other /other")).toBeVisible();
  await vi.waitFor(() => expect(calls.history).toContain("ssh:other:/other"));
  expect(calls.status).toContain("ssh:other:/other");
  expect(calls.diff).toContain("ssh:other:/other");
  expect(calls.diffPath.length).toBeGreaterThan(0);
  expect(calls.diffPath.every((path) => typeof path === "string" && path.length > 0)).toBe(true);
});

it.each([550, 900])(
  "preserves the header and fills the panel while switching at %ipx",
  async (width) => {
    let finish!: () => void;
    calls.waitOther = new Promise<void>((resolve) => {
      finish = resolve;
    });
    useGitPanelViewStore.getState().setActiveView("changes");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      const screen = await render(
        <QueryClientProvider client={client}>
          <div data-testid="panel" style={{ height: 600, width }}>
            <GitPanelContent activeThreadId={"thread" as never} />
          </div>
        </QueryClientProvider>,
      );
      await expect.element(screen.getByText("Workspace branch controls")).toBeVisible();
      await screen.getByRole("button", { name: "Select other" }).click();
      const loader = screen.getByRole("status");
      await expect.element(loader).toBeVisible();
      await expect.element(screen.getByText("Loading git state...")).toBeInTheDocument();
      await expect.element(screen.getByRole("button", { name: "Select other" })).toBeVisible();
      const panelBounds = screen.getByTestId("panel").element().getBoundingClientRect();
      const loaderBounds = loader.element().getBoundingClientRect();
      expect(loaderBounds.width).toBe(panelBounds.width);
      expect(loaderBounds.bottom).toBe(panelBounds.bottom);
      expect(loaderBounds.height).toBeGreaterThan(panelBounds.height / 2);
      const fieldBounds = (label: string) => {
        const field = screen.getByText(label).element().parentElement!;
        const { x, y, width, height } = field.getBoundingClientRect();
        return { x, y, width, height };
      };
      const loadingRepository = fieldBounds("Current repository");
      const loadingBranch = fieldBounds("Current branch");
      await expect.element(screen.getByText("Sync /other no thread")).not.toBeInTheDocument();
      finish();
      await expect.element(screen.getByText("Changes ssh:other /other")).toBeVisible();
      await expect.element(loader).not.toBeInTheDocument();
      expect(fieldBounds("Current repository")).toEqual(loadingRepository);
      expect(fieldBounds("Current branch")).toEqual(loadingBranch);
      const header = screen.getByText("Current branch").element().closest(".border-b")!;
      expect(header.getBoundingClientRect().bottom).toBe(loaderBounds.top);
    } finally {
      finish();
      calls.waitOther = null;
    }
  },
);

it("keeps the selected repository when an earlier status request finishes late", async () => {
  let finish!: () => void;
  calls.waitCurrent = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    const screen = await render(
      <QueryClientProvider client={client}>
        <div style={{ width: 900, height: 600 }}>
          <GitPanelContent activeThreadId={"thread" as never} />
        </div>
      </QueryClientProvider>,
    );
    await screen.getByRole("button", { name: "Select other" }).click();
    await expect.element(screen.getByText("Sync /other no thread")).toBeVisible();
    finish();
    await vi.waitFor(() =>
      expect(client.getQueryData(["status", "local", "/current"])).toBeTruthy(),
    );
    await expect.element(screen.getByText("Sync /other no thread")).toBeVisible();
    await expect.element(screen.getByText("Workspace branch controls")).not.toBeInTheDocument();
  } finally {
    finish();
    calls.waitCurrent = null;
  }
});

it("allows dragging for different paths on the same execution target", async () => {
  calls.workspaceTarget = "local";
  useGitPanelViewStore.getState().setActiveView("changes");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const screen = await render(
    <QueryClientProvider client={client}>
      <GitPanelContent activeThreadId={"thread" as never} />
    </QueryClientProvider>,
  );
  await expect.element(screen.getByText("Changes local /current")).toBeVisible();
  expect(
    screen.getByText("Changes local /current").element().getAttribute("data-drag-allowed"),
  ).toBe("true");
  await screen.getByRole("button", { name: "Select local" }).click();
  await expect.element(screen.getByText("Changes local /local")).toBeVisible();
  expect(screen.getByText("Changes local /local").element().getAttribute("data-drag-allowed")).toBe(
    "true",
  );
});

it("disables dragging without an active thread", async () => {
  useGitPanelViewStore.getState().setActiveView("changes");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const screen = await render(
    <QueryClientProvider client={client}>
      <GitPanelContent />
    </QueryClientProvider>,
  );
  await expect.element(screen.getByText("Changes local /current")).toBeVisible();
  expect(
    screen.getByText("Changes local /current").element().getAttribute("data-drag-allowed"),
  ).toBe("false");
});

it("shows project context only for a different project, even when names match", async () => {
  calls.workspaceTarget = "local";
  useGitPanelViewStore.getState().setActiveView("changes");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const screen = await render(
    <QueryClientProvider client={client}>
      <div style={{ width: 900 }}>
        <GitPanelContent activeThreadId={"thread" as never} />
      </div>
    </QueryClientProvider>,
  );
  await expect.element(screen.getByText("Workspace branch controls")).toBeVisible();
  await screen.getByRole("button", { name: "Select project root" }).click();
  await expect.element(screen.getByText("Changes local /root")).toBeVisible();
  await expect.element(screen.getByText("Current project")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Select local" }).click();
  await expect.element(screen.getByText("Changes local /local")).toBeVisible();
  await expect.element(screen.getByText("Current project")).toBeVisible();
  expect(screen.getByText("Location").element().getAttribute("data-target")).toBe("local");
  await screen.getByRole("button", { name: "Select remote root" }).click();
  await expect.element(screen.getByText("Changes ssh:other /root")).toBeVisible();
  await expect.element(screen.getByText("Current project")).toBeVisible();
});

it("disables local file dragging when the chat workspace is remote", async () => {
  calls.workspaceTarget = "ssh:current";
  useGitPanelViewStore.getState().setActiveView("changes");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const screen = await render(
    <QueryClientProvider client={client}>
      <GitPanelContent activeThreadId={"thread" as never} />
    </QueryClientProvider>,
  );
  await expect.element(screen.getByText("Workspace branch controls")).toBeVisible();
  await screen.getByRole("button", { name: "Select local" }).click();
  await expect.element(screen.getByText("Changes local /local")).toBeVisible();
  expect(screen.getByText("Changes local /local").element().getAttribute("data-drag-allowed")).toBe(
    "false",
  );
  calls.workspaceTarget = "local";
});

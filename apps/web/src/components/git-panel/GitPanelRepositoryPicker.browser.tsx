import "../../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

const mocks = vi.hoisted(() => ({
  projects: [
    { id: "other-project", name: "Other", cwd: "/other", executionTargetId: "ssh:other" },
    { name: "Not Git", cwd: "/plain", executionTargetId: "local" },
    { name: "Offline", cwd: "/offline", executionTargetId: "local" },
  ],
  listBranches: vi.fn(),
  refreshStatus: vi.fn(),
  loadMore: vi.fn(),
  listeners: new Set<() => void>(),
  catalog: {
    projectCatalogCursorByScope: { local: null, remote: null } as Record<string, string | null>,
    projectCatalogLoadingByScope: { local: false, remote: false },
    projectCatalogRemainingCountByScope: { local: 0, remote: 0 },
    projectCatalogErrorByScope: { local: null, remote: null } as Record<string, string | null>,
    projectCatalogRetryHeadByScope: { local: false, remote: false },
  },
}));
vi.mock("~/stores/main", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useStore: (selector: (state: unknown) => unknown) =>
      useSyncExternalStore(
        (listener) => {
          mocks.listeners.add(listener);
          return () => mocks.listeners.delete(listener);
        },
        () => selector({ projects: mocks.projects, ...mocks.catalog }),
      ),
  };
});
vi.mock("~/rpc/nativeApi", () => ({
  ensureNativeApi: () => ({
    git: { listBranches: mocks.listBranches, refreshStatus: mocks.refreshStatus },
  }),
  readNativeApi: () => ({}),
}));
vi.mock("~/routes/-__root.bounded-bootstrap", () => ({
  loadMoreProjectCatalog: mocks.loadMore,
}));
import { GitPanelRepositoryPicker } from "./GitPanelRepositoryPicker";

it("checks with bounded concurrency across reopen and lists only verified repositories", async () => {
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let active = 0;
  let maximum = 0;
  mocks.listBranches.mockImplementation(async ({ cwd }: { cwd: string }) => {
    active++;
    maximum = Math.max(maximum, active);
    try {
      if (cwd === "/other") await gate;
      if (cwd === "/offline") throw new Error("offline");
      return { isRepo: cwd !== "/plain" };
    } finally {
      active--;
    }
  });
  const select = vi.fn();
  const workspace = { name: "Current", cwd: "/worktree", executionTargetId: "local" };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const screen = await render(
    <QueryClientProvider client={client}>
      <GitPanelRepositoryPicker current={workspace} workspace={workspace} onSelect={select} />
    </QueryClientProvider>,
  );
  expect(mocks.listBranches).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Switch Git repository" }).click();
  await expect.poll(() => mocks.listBranches.mock.calls.length).toBe(4);
  expect(mocks.listBranches).toHaveBeenCalledWith(
    { cwd: "/other", executionTargetId: "ssh:other", limit: 1 },
    { signal: expect.any(AbortSignal) },
  );
  expect(mocks.refreshStatus).not.toHaveBeenCalled();
  await expect.element(page.getByText(/candidates unavailable/)).not.toBeInTheDocument();
  await expect.element(page.getByRole("menuitem", { name: /Current/ })).toBeVisible();
  await expect.element(page.getByText("Not Git")).not.toBeInTheDocument();
  await expect.element(page.getByText("Offline")).not.toBeInTheDocument();
  await expect.element(page.getByRole("menuitem", { name: /Other/ })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Switch Git repository" }).click();
  await screen.getByRole("button", { name: "Switch Git repository" }).click();
  await expect.element(page.getByRole("menuitem", { name: /Current/ })).toBeVisible();
  await expect.element(page.getByText(/candidates unavailable/)).not.toBeInTheDocument();
  expect(maximum).toBeLessThanOrEqual(3);
  release?.();
  await expect.element(page.getByRole("menuitem", { name: /Other/ })).toBeVisible();
  expect(mocks.listBranches.mock.calls.filter(([input]) => input.cwd === "/other")).toHaveLength(1);
  expect(mocks.listBranches.mock.calls.filter(([input]) => input.cwd === "/plain")).toHaveLength(1);
  expect(mocks.listBranches).toHaveBeenCalledWith(
    { cwd: "/plain", executionTargetId: "local", limit: 1 },
    { signal: expect.any(AbortSignal) },
  );
  await page.getByRole("menuitem", { name: /Other/ }).click();
  expect(select).toHaveBeenCalledWith({
    name: "Other",
    cwd: "/other",
    executionTargetId: "ssh:other",
    projectId: "other-project",
  });
  expect(mocks.refreshStatus).not.toHaveBeenCalled();
});

it("cancels stalled checks before starting queued candidates, including after reopening", async () => {
  mocks.listBranches.mockReset();
  mocks.projects.splice(
    0,
    mocks.projects.length,
    ...["slow-a", "slow-b", "slow-c", "healthy"].map((name) => ({
      id: name,
      name,
      cwd: `/${name}`,
      executionTargetId: `ssh:${name}`,
    })),
  );
  let active = 0;
  let maxActive = 0;
  mocks.listBranches.mockImplementation(
    async ({ cwd }: { cwd: string }, { signal }: { signal: AbortSignal }) => {
      active++;
      maxActive = Math.max(maxActive, active);
      try {
        if (cwd !== "/healthy")
          await new Promise<void>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          });
        return { isRepo: true };
      } finally {
        active--;
      }
    },
  );
  const client = new QueryClient();
  const screen = await render(
    <QueryClientProvider client={client}>
      <GitPanelRepositoryPicker current={null} workspace={null} onSelect={vi.fn()} />
    </QueryClientProvider>,
  );
  const trigger = screen.getByRole("button", { name: "Switch Git repository" });
  await trigger.click();
  await expect.poll(() => mocks.listBranches.mock.calls.length).toBe(3);
  await trigger.click();
  await trigger.click();
  await expect.element(page.getByText("Checking 4 candidates…")).toBeVisible();
  expect(mocks.listBranches.mock.calls.filter(([input]) => input.cwd === "/healthy")).toHaveLength(
    0,
  );
  await expect
    .poll(() => mocks.listBranches.mock.calls.some(([input]) => input.cwd === "/healthy"), {
      timeout: 12_000,
    })
    .toBe(true);
  await expect.element(page.getByRole("menuitem", { name: /healthy/ })).toBeVisible();
  await expect.element(page.getByText(/candidates unavailable/)).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("menuitem", { name: /slow-a|slow-b|slow-c/ }))
    .not.toBeInTheDocument();
  expect(maxActive).toBeLessThanOrEqual(3);
  expect(mocks.listBranches.mock.calls.filter(([input]) => input.cwd === "/slow-a")).toHaveLength(
    1,
  );
}, 20_000);

it("loads catalog pages per scope and exposes loading and retry states", async () => {
  mocks.projects.splice(0);
  mocks.listBranches.mockReset().mockResolvedValue({ isRepo: true });
  mocks.loadMore.mockReset().mockResolvedValue(undefined);
  mocks.catalog.projectCatalogCursorByScope.local = "next";
  mocks.catalog.projectCatalogRetryHeadByScope.remote = true;
  mocks.catalog.projectCatalogRemainingCountByScope.local = 2;
  mocks.catalog.projectCatalogErrorByScope.remote = "offline";
  const client = new QueryClient();
  const renderPicker = () => (
    <QueryClientProvider client={client}>
      <GitPanelRepositoryPicker current={null} workspace={null} onSelect={vi.fn()} />
    </QueryClientProvider>
  );
  const screen = await render(renderPicker());
  await screen.getByRole("button", { name: "Switch Git repository" }).click();
  await page.getByRole("menuitem", { name: "Load 2 more projects" }).click();
  expect(mocks.loadMore).toHaveBeenCalledWith({ api: {}, scope: "local" });
  await page.getByRole("menuitem", { name: "Retry loading workspaces" }).click();
  expect(mocks.loadMore).toHaveBeenCalledWith({ api: {}, scope: "remote" });
  mocks.catalog.projectCatalogLoadingByScope.local = true;
  mocks.listeners.forEach((listener) => listener());
  await expect
    .element(page.getByRole("menuitem", { name: "Loading projects..." }))
    .toHaveAttribute("data-disabled", "");
  mocks.projects = [{ id: "new", name: "New repository", cwd: "/new", executionTargetId: "local" }];
  mocks.catalog.projectCatalogLoadingByScope.local = false;
  mocks.catalog.projectCatalogCursorByScope.local = null;
  mocks.catalog.projectCatalogRetryHeadByScope.remote = false;
  mocks.listeners.forEach((listener) => listener());
  await expect.element(page.getByRole("menuitem", { name: /New repository/ })).toBeVisible();
  expect(mocks.listBranches).toHaveBeenCalledWith(
    { cwd: "/new", executionTargetId: "local", limit: 1 },
    { signal: expect.any(AbortSignal) },
  );
  await expect
    .element(page.getByRole("menuitem", { name: /more projects/ }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("menuitem", { name: /loading workspaces/ }))
    .not.toBeInTheDocument();
});

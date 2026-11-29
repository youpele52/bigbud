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
}));
vi.mock("~/stores/main", () => ({
  useStore: (selector: (state: unknown) => unknown) => selector({ projects: mocks.projects }),
}));
vi.mock("~/rpc/nativeApi", () => ({
  ensureNativeApi: () => ({
    git: { listBranches: mocks.listBranches, refreshStatus: mocks.refreshStatus },
  }),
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
  await expect.element(page.getByText("1 candidates unavailable")).toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: /Current/ })).toBeVisible();
  await expect.element(page.getByText("Not Git")).not.toBeInTheDocument();
  await expect.element(page.getByText("Offline")).not.toBeInTheDocument();
  await expect.element(page.getByRole("menuitem", { name: /Other/ })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Switch Git repository" }).click();
  await screen.getByRole("button", { name: "Switch Git repository" }).click();
  await expect.element(page.getByRole("menuitem", { name: /Current/ })).toBeVisible();
  await expect.element(page.getByText("1 candidates unavailable")).toBeVisible();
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
  await expect.element(page.getByText("3 candidates unavailable")).toBeVisible();
  expect(maxActive).toBeLessThanOrEqual(3);
  expect(mocks.listBranches.mock.calls.filter(([input]) => input.cwd === "/slow-a")).toHaveLength(
    1,
  );
}, 20_000);

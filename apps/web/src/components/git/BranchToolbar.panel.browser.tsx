import "../../index.css";
import type { WorktreeInventory } from "@bigbud/contracts/workspace/worktrees.ts";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { BranchToolbarPanelLayout } from "./BranchToolbar.panel";
import { WorktreeToolbarPicker } from "./WorktreeToolbarPicker";

const inventory: WorktreeInventory = {
  repository: "/repo/.git",
  checkoutPath: "/repo",
  linkedCount: 1,
  local: true,
  entries: [
    {
      path: "/repo",
      name: "repo",
      branch: "main",
      head: "abc",
      identity: "1:1",
      main: true,
      bare: false,
      locked: null,
      prunable: null,
    },
    {
      path: "/trees/feature",
      name: "feature",
      branch: "feature",
      head: "def",
      identity: "1:2",
      main: false,
      bare: false,
      locked: null,
      prunable: null,
    },
  ],
};

function layout(width: number, worktree = true) {
  return (
    <div style={{ width }}>
      <BranchToolbarPanelLayout
        project={<button>Repository</button>}
        branch={<button>Branch</button>}
        sync={<button>Fetch</button>}
        worktree={
          worktree ? (
            <WorktreeToolbarPicker
              inventory={inventory}
              selectedPath="/repo"
              disabled={false}
              onRefresh={vi.fn()}
              onCreate={vi.fn()}
              onSelect={vi.fn()}
              onDelete={vi.fn()}
            />
          ) : null
        }
      />
    </div>
  );
}

it("keeps branch and fetch visible and opens the existing worktree picker from overflow", async () => {
  const screen = await render(layout(400));
  await expect.element(screen.getByRole("button", { name: "Branch" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Fetch" })).toBeVisible();
  await screen.getByRole("button", { name: "More repository and worktree options" }).click();
  await expect.element(page.getByRole("button", { name: "Repository", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Worktree: Main checkout" }).click();
  await expect.element(page.getByRole("textbox", { name: "Search worktrees" })).toBeVisible();
});

it("uses equal foreground color for enabled overflow controls without overriding disabled controls", async () => {
  const screen = await render(
    <div style={{ width: 400 }}>
      <BranchToolbarPanelLayout
        project={<button className="text-foreground">Repository</button>}
        branch={<button>Branch</button>}
        sync={<button>Fetch</button>}
        worktree={
          <>
            <button className="text-muted-foreground/70">Worktree</button>
            <button disabled className="text-muted-foreground/70">
              Disabled
            </button>
          </>
        }
      />
    </div>,
  );
  await screen.getByRole("button", { name: "More repository and worktree options" }).click();
  const repository = page.getByRole("button", { name: "Repository", exact: true }).element();
  const worktree = page.getByRole("button", { name: "Worktree", exact: true }).element();
  const disabled = page.getByRole("button", { name: "Disabled" }).element();
  expect(getComputedStyle(worktree).color).toBe(getComputedStyle(repository).color);
  expect(getComputedStyle(disabled).color).not.toBe(getComputedStyle(repository).color);
  expect(disabled.hasAttribute("disabled")).toBe(true);
});

const projectContextLayout = (width: number) => (
  <div style={{ width }}>
    <BranchToolbarPanelLayout
      projectContext={<span>Active project name</span>}
      project={<button>Repository</button>}
      branch={<button>Branch</button>}
      worktree={null}
      sync={<button>Fetch</button>}
    />
  </div>
);

it("places current project before repository and keeps it accessible in narrow overflow", async () => {
  const wide = await render(projectContextLayout(900));
  await expect.element(wide.getByText("Current project")).toBeVisible();
  const projectLabel = wide.getByText("Current project").element();
  const repositoryLabel = wide.getByText("Current repository").element();
  expect(
    projectLabel.compareDocumentPosition(repositoryLabel) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  await wide.unmount();
  const narrow = await render(projectContextLayout(400));
  await narrow.getByRole("button", { name: "More repository and worktree options" }).click();
  await expect.element(page.getByRole("dialog").getByText("Current project")).toBeVisible();
  await expect.element(page.getByRole("dialog").getByText("Active project name")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Repository", exact: true })).toBeVisible();
});

it("keeps the repository visible while moving the worktree into overflow at intermediate width", async () => {
  const screen = await render(layout(550));
  await expect
    .element(screen.getByRole("button", { name: "Repository", exact: true }))
    .toBeVisible();
  await screen.getByRole("button", { name: "More repository and worktree options" }).click();
  await expect.element(page.getByRole("button", { name: "Worktree: Main checkout" })).toBeVisible();
});

it("orders the wide toolbar as repository, worktree, branch, then sync", async () => {
  const screen = await render(layout(640));
  await expect
    .element(screen.getByRole("button", { name: "Repository", exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Worktree: Main checkout" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "More repository and worktree options" }))
    .not.toBeInTheDocument();

  const left = (label: string) => screen.getByText(label).element().getBoundingClientRect().left;
  expect(left("Current repository")).toBeLessThan(left("Current worktree"));
  expect(left("Current worktree")).toBeLessThan(left("Current branch"));
  expect(left("Current branch")).toBeLessThan(left("Fetch"));
});

it("reserves usable space for sync at wide and reference widths", async () => {
  for (const width of [640, 1200]) {
    const screen = await render(layout(width));
    const sync = screen.getByRole("button", { name: "Fetch" }).element().parentElement!;
    expect(sync.getBoundingClientRect().width).toBeGreaterThanOrEqual(144);
    expect(sync.scrollWidth).toBeLessThanOrEqual(sync.clientWidth);
    await screen.unmount();
  }
});

it("shows secondary controls directly when wide and omits absent worktrees", async () => {
  const screen = await render(layout(900, false));
  await expect.element(screen.getByRole("button", { name: "Repository" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Branch" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Fetch" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "More repository and worktree options" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: /^Worktree:/ })).not.toBeInTheDocument();
});

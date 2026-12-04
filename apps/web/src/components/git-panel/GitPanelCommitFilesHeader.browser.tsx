import "../../index.css";
import { expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { GitPanelCommitFilesHeader } from "./GitPanelCommitFilesHeader";

const files = [
  { path: "src/a.ts", insertions: 3, deletions: 1 },
  { path: "src/b.ts", insertions: 2, deletions: 5 },
];

it("summarizes file count and line totals with diff colors", async () => {
  const screen = await render(<GitPanelCommitFilesHeader files={files} />);
  const label = screen.getByText("Changed files", { exact: true });
  await expect.element(label).toHaveClass(/font-semibold/);
  expect(label.element().parentElement?.textContent).toBe("2 Changed files");
  expect(getComputedStyle(label.element()).fontSize).toBe("14px");
  await expect.element(screen.getByText("+5", { exact: true })).toHaveClass(/text-success/);
  await expect.element(screen.getByText("−6", { exact: true })).toHaveClass(/text-destructive/);
});

it("uses the singular label for a single changed file", async () => {
  const screen = await render(<GitPanelCommitFilesHeader files={[files[0]!]} />);
  expect(
    screen.getByText("Changed file", { exact: true }).element().parentElement?.textContent,
  ).toBe("1 Changed file");
});

it("keeps the totals and the label on opposite ends and stacks them when narrow", async () => {
  const screen = await render(
    <div style={{ width: 120 }}>
      <GitPanelCommitFilesHeader files={files} />
    </div>,
  );
  const header = screen.getByText("Changed files", { exact: true }).element().closest("div")!;
  expect(getComputedStyle(header).justifyContent).toBe("space-between");
  expect(getComputedStyle(header).flexWrap).toBe("wrap");
  const label = screen.getByText("Changed files", { exact: true }).element();
  const totals = screen.getByText("+5", { exact: true }).element().parentElement!;
  expect(totals.getBoundingClientRect().top).toBeGreaterThan(label.getBoundingClientRect().bottom);
  // Wrapped totals stay flush with the header's right padding instead of snapping left.
  expect(
    Math.abs(totals.getBoundingClientRect().right - (header.getBoundingClientRect().right - 12)),
  ).toBeLessThanOrEqual(1);
});

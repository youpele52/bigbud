import "../../index.css";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { RunningTerminalList } from "./RunningTerminalList";
import type { RunningTerminalListRow } from "./RunningTerminalList.logic";

const row = (key: string, extra: Partial<RunningTerminalListRow> = {}): RunningTerminalListRow => ({
  key,
  title: key,
  agent: null,
  state: "idle",
  detail: null,
  tooltip: null,
  marker: null,
  order: key,
  ...extra,
});

it("renders the sidebar list contract: dots, sections, row actions and footer", async () => {
  const handlers = {
    onShow: vi.fn(),
    onClose: vi.fn(),
    onKeep: vi.fn(),
    onCloseAll: vi.fn(),
    onCloseIdle: vi.fn(),
  };
  const screen = await render(
    <RunningTerminalList
      title="Running terminals · bigbud"
      liveCount={2}
      rows={[
        row("Build", { state: "busy", tooltip: "Present · Thread A" }),
        row("Docs", { state: "closing", detail: "Closes in 5 minutes" }),
      ]}
      sections={[{ key: "other", title: "In other threads", rows: [row("Old")], muted: true }]}
      idleCount={2}
      showLabel={(item) => `Show ${item.title}`}
      closeLabel="Close terminal"
      {...handlers}
    />,
  );
  try {
    await expect.element(page.getByText("Running terminals · bigbud")).toBeVisible();
    await expect.element(page.getByText("2 live")).toBeVisible();
    await expect.element(page.getByText("In other threads (1)")).toBeVisible();
    await expect.element(page.getByRole("img", { name: "Busy" })).toBeVisible();
    await expect.element(page.getByText("Closes in 5 minutes")).toBeVisible();
    expect(page.getByRole("button", { name: "Refresh terminals" }).query()).toBeNull();
    await page.getByRole("button", { name: "Show Build" }).click();
    expect(handlers.onShow).toHaveBeenCalledWith(expect.objectContaining({ key: "Build" }));
    await page.getByRole("button", { name: "Keep open" }).click();
    expect(handlers.onKeep).toHaveBeenCalledWith(expect.objectContaining({ key: "Docs" }));
    await page.getByRole("button", { name: "Close terminal" }).last().click();
    expect(handlers.onClose).toHaveBeenCalledWith(expect.objectContaining({ key: "Old" }));
    await page.getByRole("button", { name: "Close all" }).click();
    expect(handlers.onCloseAll).toHaveBeenCalledOnce();
    await page.getByRole("button", { name: "Close idle (2)" }).click();
    expect(handlers.onCloseIdle).toHaveBeenCalledOnce();
  } finally {
    await screen.unmount();
  }
});

it("disables actions while busy and offers refresh only when asked", async () => {
  const onRefresh = vi.fn();
  const screen = await render(
    <RunningTerminalList
      title="Running terminals · box"
      rows={[row("app", { marker: "This pane", detail: "/srv/app", state: "running" })]}
      idleCount={0}
      disabled
      showLabel={(item) => `Open ${item.title}`}
      closeLabel="Stop terminal"
      onShow={vi.fn()}
      onClose={vi.fn()}
      onCloseAll={vi.fn()}
      onCloseIdle={vi.fn()}
      onRefresh={onRefresh}
    />,
  );
  try {
    await expect.element(page.getByRole("button", { name: "Open app" })).toBeDisabled();
    await expect
      .element(page.getByRole("button", { name: "Open app" }))
      .toMatchTextContent("This pane");
    await expect.element(page.getByRole("button", { name: "Stop terminal" })).toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Refresh terminals" })).toBeDisabled();
    expect(page.getByRole("button", { name: /Close idle/ }).query()).toBeNull();
  } finally {
    await screen.unmount();
  }
});

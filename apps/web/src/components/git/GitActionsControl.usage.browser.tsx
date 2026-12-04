import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { useRightPanelTabsStore } from "~/stores/rightPanel/rightPanelTabs.store";
import { GitActionsControlActions } from "./GitActionsControl.actions";

function findMenuItem(text: string): HTMLElement | null {
  return (
    Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (item) => item.textContent?.trim() === text,
    ) ?? null
  );
}

describe("GitActionsControl Usage quick action", () => {
  afterEach(() => {
    useRightPanelTabsStore.setState(useRightPanelTabsStore.getInitialState());
  });

  it.each([
    { initialPanel: "hidden", panelOpen: false, tasksItem: "Show tasks" },
    { initialPanel: "open on another tab", panelOpen: true, tasksItem: "Hide tasks" },
  ])("opens Usage when the panel is $initialPanel", async ({ panelOpen, tasksItem }) => {
    const panel = useRightPanelTabsStore.getState();
    if (panelOpen) panel.openTab("usage");
    panel.openTab("files");
    if (!panelOpen) panel.closeRightPanel();
    expect(useRightPanelTabsStore.getState()).toMatchObject({
      activeTabId: "files",
      rightPanelOpen: panelOpen,
    });

    const host = document.createElement("div");
    document.body.append(host);
    const screen = await render(
      <GitActionsControlActions
        gitCwd={null}
        showGit={false}
        queryClient={new QueryClient()}
        isRepo={false}
        isInitPending={false}
        isGitActionRunning={false}
        hasOriginRemote={false}
        gitStatusForActions={null}
        gitStatusError={null}
        gitActionMenuItems={[]}
        planCardLabel="Tasks"
        planCardOpen={panelOpen}
        onMenuItemSelect={vi.fn()}
        showUsage
        onTogglePlanCard={vi.fn()}
      />,
      { container: host },
    );

    try {
      document.querySelector<HTMLButtonElement>('[aria-label="Quick actions"]')?.click();
      await vi.waitFor(() => expect(findMenuItem("Usage")).toBeTruthy());

      const items = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'));
      const usageItem = findMenuItem("Usage")!;
      expect(findMenuItem("Open Terminal")).toBeNull();
      expect(items.indexOf(usageItem) + 1).toBe(items.indexOf(findMenuItem(tasksItem)!));

      usageItem.click();
      const state = useRightPanelTabsStore.getState();
      expect(state).toMatchObject({ activeTabId: "usage", rightPanelOpen: true });
      expect(state.openTabs).toEqual(panelOpen ? ["usage", "files"] : ["files", "usage"]);
    } finally {
      await screen.unmount();
      host.remove();
    }
  });
});

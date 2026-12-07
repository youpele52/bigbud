import "../../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { DEFAULT_BINDINGS } from "../../models/keybindings/keybindings.models.test.helpers";
import { SidebarProvider } from "../ui/sidebar";

const mocks = vi.hoisted(() => ({
  snapshots: [] as Array<{ state: string }>,
  listeners: new Set<() => void>(),
}));

vi.mock("./transferStore", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    mocks.listeners.add(listener);
    return () => {
      mocks.listeners.delete(listener);
    };
  };
  return { useTransferSnapshots: () => useSyncExternalStore(subscribe, () => mocks.snapshots) };
});
vi.mock("./TransferPanel", () => ({
  TransferPanel: ({ onClose }: { onClose: () => void }) => (
    <section aria-label="Transfers">
      <button type="button" onClick={onClose}>
        Close transfers
      </button>
    </section>
  ),
}));

import { ChatHeader } from "../chat/common/ChatHeader";

function expectTransferArrowColors(icon: SVGElement, upColor: string, downColor: string) {
  const [up, down] = icon.querySelectorAll("path");
  const probe = document.createElement("span");
  document.body.append(probe);
  try {
    probe.style.color = `var(${upColor})`;
    expect(getComputedStyle(up!).stroke).toBe(getComputedStyle(probe).color);
    probe.style.color = `var(${downColor})`;
    expect(getComputedStyle(down!).stroke).toBe(getComputedStyle(probe).color);
  } finally {
    probe.remove();
  }
}

describe("header transfer tray", () => {
  async function renderHeader(states: string[]) {
    mocks.snapshots = states.map((state) => ({ state }));
    const queryClient = new QueryClient();
    const headerProps = {
      activeThreadId: "thread-1" as never,
      activeThreadTitle: "Thread",
      activeProjectName: undefined,
      activeProjectScripts: undefined,
      preferredScriptId: null,
      keybindings: DEFAULT_BINDINGS,
      availableEditors: [],
      openInCwd: null,
      sidebarToggleShortcutLabel: null,
      rightPanelToggleShortcutLabel: null,
      rightPanelOpen: false,
      planCardLabel: "Tasks",
      planCardOpen: false,
      terminalLayoutMode: "chat-only" as const,
      onOpenOrchestra: vi.fn(),
      onRunProjectScript: vi.fn(),
      onAddProjectScript: vi.fn(async () => undefined),
      onUpdateProjectScript: vi.fn(async () => undefined),
      onDeleteProjectScript: vi.fn(async () => undefined),
      onTogglePlanCard: vi.fn(),
      onSelectTerminalLayout: vi.fn(),
      onToggleRightPanel: vi.fn(),
    };
    await render(
      <QueryClientProvider client={queryClient}>
        <SidebarProvider>
          <div
            className="min-w-0 flex-1"
            data-overflow-root
            style={{ height: 100, overflowX: "hidden", position: "relative" }}
          >
            <ChatHeader {...headerProps} />
          </div>
        </SidebarProvider>
      </QueryClientProvider>,
    );
  }

  it.each([{ states: [] }, { states: ["done"] }, { states: ["paused"] }])(
    "keeps Transfers in Quick actions without an active shortcut ($states)",
    async ({ states }) => {
      await renderHeader(states);
      await expect
        .element(page.getByRole("button", { name: "Transfers", exact: true }))
        .not.toBeInTheDocument();
      await userEvent.click(page.getByRole("button", { name: "Quick actions" }));
      const entries = page
        .getByRole("menuitem")
        .elements()
        .map((entry) => entry.textContent?.trim());
      expect(entries.slice(-2)).toEqual(["Transfers", "Show tasks"]);
      const idleIcon = page
        .getByRole("menuitem", { name: "Transfers" })
        .element()
        .querySelector("svg")!;
      const tasksIcon = page
        .getByRole("menuitem", { name: "Show tasks" })
        .element()
        .querySelector("svg")!;
      const tasksStyle = getComputedStyle(tasksIcon);
      expect(getComputedStyle(idleIcon).opacity).toBe(tasksStyle.opacity);
      expect(
        Array.from(idleIcon.querySelectorAll("path"), (path) => getComputedStyle(path).stroke),
      ).toEqual([tasksStyle.stroke, tasksStyle.stroke]);
      expect(getComputedStyle(idleIcon).animationName).toBe("none");
      await userEvent.click(page.getByRole("menuitem", { name: "Transfers", exact: true }));
      await expect.element(page.getByRole("region", { name: "Transfers" })).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.element(page.getByRole("button", { name: "Quick actions" })).toHaveFocus();
    },
  );

  it("opens from the active shortcut and escapes header overflow clipping", async () => {
    await renderHeader(["queued", "done"]);
    await userEvent.click(page.getByRole("button", { name: "Quick actions" }));
    const menuItem = page.getByRole("menuitem", { name: "Transfers", exact: true });
    expectTransferArrowColors(menuItem.element().querySelector("svg")!, "--info", "--destructive");
    await userEvent.click(menuItem);
    await expect.element(page.getByRole("region", { name: "Transfers" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    const trigger = page.getByRole("button", { name: "Transfers", exact: true });
    await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
    const icon = trigger.element().querySelector("svg")!;
    expectTransferArrowColors(icon, "--info", "--destructive");
    expect(getComputedStyle(icon).animationName).toBe(
      matchMedia("(prefers-reduced-motion: reduce)").matches ? "none" : "breathe",
    );
    await userEvent.click(trigger);
    await expect.element(page.getByRole("region", { name: "Transfers" })).toBeVisible();
    await expect.element(trigger).toHaveAttribute("aria-expanded", "true");
    await expect.element(page.getByText("1")).toBeVisible();

    const tray = page.getByRole("region", { name: "Transfers" }).element();
    const positioner = tray.closest('[data-slot="popover-positioner"]');
    expect(positioner).not.toBeNull();
    expect(positioner?.closest("[data-overflow-root]")).toBeNull();
    const popup = tray.closest<HTMLElement>('[data-slot="popover-popup"]')!;
    expect(getComputedStyle(popup).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    expect(getComputedStyle(popup).borderTopWidth).toBe("0px");

    mocks.snapshots = [{ state: "done" }];
    for (const listener of mocks.listeners) listener();
    await expect.element(trigger).not.toBeInTheDocument();
    await expect.element(page.getByRole("region", { name: "Transfers" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Close transfers" }));
    await expect.element(page.getByRole("region", { name: "Transfers" })).not.toBeInTheDocument();
  });
});

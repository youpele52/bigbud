import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { DEFAULT_BINDINGS } from "../../models/keybindings/keybindings.models.test.helpers";
import { SidebarProvider } from "../ui/sidebar";

const mocks = vi.hoisted(() => ({ snapshots: [] as Array<{ state: string }> }));

vi.mock("./transferStore", () => ({ useTransferSnapshots: () => mocks.snapshots }));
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

describe("header transfer tray", () => {
  it("opens from the mounted chat header and escapes its overflow clipping", async () => {
    mocks.snapshots = [{ state: "queued" }, { state: "done" }];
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
            data-overflow-root
            style={{ height: 100, overflowX: "hidden", position: "relative" }}
          >
            <ChatHeader {...headerProps} />
          </div>
        </SidebarProvider>
      </QueryClientProvider>,
    );

    const trigger = page.getByRole("button", { name: "Transfers", exact: true });
    await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(trigger);
    await expect.element(page.getByRole("region", { name: "Transfers" })).toBeVisible();
    await expect.element(trigger).toHaveAttribute("aria-expanded", "true");
    await expect.element(page.getByText("1")).toBeVisible();

    const tray = page.getByRole("region", { name: "Transfers" }).element();
    const positioner = tray.closest('[data-slot="popover-positioner"]');
    expect(positioner).not.toBeNull();
    expect(positioner?.closest("[data-overflow-root]")).toBeNull();

    await userEvent.click(page.getByRole("button", { name: "Close transfers" }));
    await expect.element(page.getByRole("region", { name: "Transfers" })).not.toBeInTheDocument();
  });
});

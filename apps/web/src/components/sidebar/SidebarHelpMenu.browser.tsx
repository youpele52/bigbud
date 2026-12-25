import "../../index.css";

import type { ServerProviderUsageLimits } from "@bigbud/contracts/server/usageLimits.ts";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { page, userEvent } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { SidebarProvider } from "../ui/sidebar";

const { openBrowserPanelMock, refreshUsageLimits, providers } = vi.hoisted(() => ({
  openBrowserPanelMock: vi.fn(),
  refreshUsageLimits: vi.fn(),
  providers: [] as { enabled: boolean; usageLimits: ServerProviderUsageLimits }[],
}));

vi.mock("~/rpc/wsConnectionState", () => ({
  useWsConnectionStatus: () => ({ phase: "connected", connectedAt: 1 }),
}));
vi.mock("~/rpc/serverState", () => ({
  useServerConfig: () => ({}),
  useServerProviders: () => providers,
}));
vi.mock("~/rpc/nativeApi", () => ({
  ensureNativeApi: () => ({ server: { refreshUsageLimits } }),
  readNativeApi: () => ({ server: { refreshUsageLimits } }),
}));

vi.mock("~/stores/browser/browserPanel.actions", () => ({
  openBrowserPanel: openBrowserPanelMock,
}));

import { useWhatsNewStore, resetWhatsNewStoreForTests } from "../../stores/ui/whatsNew.store";
import { loadWhatsNewNotes } from "../whats-new/WhatsNewDialog.content";
import { SidebarHelpMenu } from "./SidebarHelpMenu";

vi.mock("../whats-new/WhatsNewDialog.content", { spy: true });

const helpDestinations = [
  ["Getting started", "https://bigbud.app/docs/#getting-started"],
  ["Using bigbud", "https://bigbud.app/docs/#using-bigbud"],
  ["Keyboard shortcuts", "https://bigbud.app/docs/#6-keyboard-shortcuts"],
  ["Tutorials", "https://www.youtube.com/@bigbudapp"],
  ["Follow bigbud on X", "https://x.com/bigbudapp"],
] as const;

async function mountHelpMenu() {
  const host = document.createElement("div");
  document.body.append(host);
  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory(),
    isServer: false,
  });
  const navigate = vi.spyOn(router, "navigate").mockResolvedValue();
  const screen = await render(
    <RouterContextProvider router={router}>
      <SidebarProvider defaultOpen>
        <SidebarHelpMenu />
      </SidebarProvider>
    </RouterContextProvider>,
    { container: host },
  );

  const cleanup = async () => {
    await screen.unmount();
    host.remove();
  };

  return {
    [Symbol.asyncDispose]: cleanup,
    cleanup,
    navigate,
  };
}

describe("SidebarHelpMenu", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    openBrowserPanelMock.mockReset();
    providers.length = 0;
    refreshUsageLimits.mockReset();
    resetWhatsNewStoreForTests();
  });

  it("shows remaining limits on hover, refreshes in place and opens full usage", async () => {
    const limits: ServerProviderUsageLimits = {
      source: "claude-agent-sdk",
      status: "available",
      subscriptionType: "team",
      checkedAt: new Date().toISOString(),
      windows: [
        {
          id: "week",
          kind: "seven-day",
          label: "7-day limit",
          utilization: 17,
          resetAt: new Date(Date.now() + 172800000).toISOString(),
        },
        {
          id: "five",
          kind: "five-hour",
          label: "5-hour limit",
          utilization: 3,
          resetAt: new Date(Date.now() + 7200000).toISOString(),
        },
      ],
    };
    providers.push(
      { enabled: true, usageLimits: limits },
      {
        enabled: true,
        usageLimits: {
          ...limits,
          source: "codex-app-server",
          subscriptionType: "prolite",
          windows: [{ ...limits.windows[0]!, utilization: 68 }],
        },
      },
      {
        enabled: true,
        usageLimits: {
          ...limits,
          source: "grok-cli",
          subscriptionType: "premium",
          windows: [{ ...limits.windows[0]!, label: "Weekly limit", utilization: 1 }],
        },
      },
      { enabled: false, usageLimits: { ...limits, source: "cursor-dashboard" } },
    );
    refreshUsageLimits.mockResolvedValue({ providers: [], outcomes: [] });
    await page.viewport(900, 600);
    await using menu = await mountHelpMenu();
    Object.assign((page.getByLabelText("Help").element() as HTMLElement).style, {
      position: "fixed",
      bottom: "12px",
      left: "210px",
    });
    await page.getByLabelText("Help").click();
    const allowance = page.getByText("Remaining allowance", { exact: true });
    await expect.element(allowance).not.toBeInTheDocument();
    expect(refreshUsageLimits).not.toHaveBeenCalled();
    await page.getByRole("menuitem", { name: "Subscription limits" }).hover();
    await expect.element(allowance).toBeVisible();
    const scrollArea = allowance.element().closest('[role="menu"]')!.firstElementChild!;
    await vi.waitFor(() =>
      expect(scrollArea.scrollHeight).toBeLessThanOrEqual(scrollArea.clientHeight + 1),
    );
    await expect.element(page.getByText("Claude", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Cursor", { exact: true })).not.toBeInTheDocument();
    await expect.element(page.getByText("32%", { exact: true })).toBeVisible();
    await expect.element(page.getByText("99%", { exact: true })).toBeVisible();
    await expect.element(page.getByText("97%", { exact: true })).toBeVisible();
    await expect.element(page.getByText("83%", { exact: true })).toBeVisible();
    await expect.element(page.getByText(/5-hour.*resets/i)).toBeVisible();
    expect(refreshUsageLimits).toHaveBeenCalledOnce();
    await page.getByLabelText("Refresh subscription limits").click();
    await vi.waitFor(() => expect(refreshUsageLimits).toHaveBeenCalledTimes(2));
    await page.getByRole("menuitem", { name: "View full usage" }).click();
    expect(menu.navigate).toHaveBeenCalledWith(expect.objectContaining({ to: "/usage" }));
    await expect.element(allowance).not.toBeInTheDocument();
  });

  it("exposes each reset by keyboard and returns to Help", async () => {
    refreshUsageLimits.mockResolvedValue({ providers: [], outcomes: [] });
    providers.push({
      enabled: true,
      usageLimits: {
        source: "claude-agent-sdk",
        status: "available",
        checkedAt: new Date().toISOString(),
        windows: [
          {
            id: "five",
            kind: "five-hour",
            label: "5-hour limit",
            utilization: 3,
            resetAt: "2030-01-15T12:00:00Z",
          },
          {
            id: "week",
            kind: "seven-day",
            label: "7-day limit",
            utilization: 17,
            resetAt: "2030-02-15T12:00:00Z",
          },
        ],
      },
    });
    await using _ = await mountHelpMenu();
    await page.getByLabelText("Help").click();
    await userEvent.keyboard("{End}{ArrowRight}");
    await expect
      .element(page.getByRole("menuitem", { name: "Refresh subscription limits" }))
      .toHaveFocus();
    for (const [label, month] of [
      ["5-hour", "January"],
      ["7-day", "February"],
    ] as const) {
      await userEvent.keyboard("{ArrowDown}");
      const row = page.getByRole("menuitem", { name: new RegExp(label) });
      await expect.element(row).toHaveFocus();
      expect(row.element().getAttribute("aria-description")).toMatch(
        new RegExp(`Resets ${month} .*2030 at`),
      );
      await expect.element(page.getByText(new RegExp(`left · Resets ${month}`))).toBeVisible();
    }
    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(page.getByRole("menuitem", { name: "Subscription limits" })).toHaveFocus();
  });

  it("supports keyboard entry and return when limits are unavailable", async () => {
    refreshUsageLimits.mockResolvedValue({ providers: [], outcomes: [] });
    await using _ = await mountHelpMenu();
    await page.getByLabelText("Help").click();
    await userEvent.keyboard("{End}{ArrowRight}");
    await expect.element(page.getByText(/limits unavailable/i)).toBeVisible();
    await expect
      .element(page.getByRole("menuitem", { name: "Refresh subscription limits" }))
      .toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(page.getByRole("menuitem", { name: "Subscription limits" })).toHaveFocus();
  });

  it("opens each help destination in the in-app browser", async () => {
    await using _ = await mountHelpMenu();

    for (const [label, url] of helpDestinations) {
      await page.getByLabelText("Help").click();
      await page.getByRole("menuitem", { name: label }).click();
      expect(openBrowserPanelMock).toHaveBeenLastCalledWith({ url });
    }
  });

  it("opens the bundled release notes in the What's new dialog", async () => {
    await using _ = await mountHelpMenu();
    await page.getByLabelText("Help").click();
    await page.getByRole("menuitem", { name: "What's new?" }).click();
    await vi.waitFor(() => expect(useWhatsNewStore.getState().open).toBe(true));
    const { opening } = useWhatsNewStore.getState();
    expect(opening).toMatchObject({ openedBy: "help", offerName: false });
    expect(opening?.notes.highlights.length).toBeGreaterThan(0);
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
  });

  it("opens the website changelog when the build has no notes", async () => {
    vi.mocked(loadWhatsNewNotes).mockResolvedValueOnce(null);
    await using _ = await mountHelpMenu();
    await page.getByLabelText("Help").click();
    await page.getByRole("menuitem", { name: "What's new?" }).click();
    await vi.waitFor(() =>
      expect(openBrowserPanelMock).toHaveBeenCalledWith({
        url: "https://bigbud.app/changelog/#whats-new",
      }),
    );
  });
});

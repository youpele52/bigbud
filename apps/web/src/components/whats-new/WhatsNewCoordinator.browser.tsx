import "../../index.css";

import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@bigbud/contracts/settings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import type { StoreApi, UseBoundStore } from "zustand";

const mocks = vi.hoisted(() => ({
  saveServer: vi.fn(),
  toast: vi.fn(),
  openLink: vi.fn(),
  bound: false,
  // Vitest browser mocks expose only the real module's exports, so the store travels here.
  settingsStore: null as UseBoundStore<StoreApi<UnifiedSettings>> | null,
}));

vi.mock("../../hooks/useSettings", async () => {
  const { create } = await import("zustand");
  const contracts = await import("@bigbud/contracts/settings");
  const store = create<UnifiedSettings>(() => ({ ...contracts.DEFAULT_UNIFIED_SETTINGS }));
  mocks.settingsStore = store;
  return {
    useSettings: (selector?: (settings: UnifiedSettings) => unknown) =>
      store((settings) => (selector ? selector(settings) : settings)),
  };
});
vi.mock("../../rpc/nativeApi", () => ({
  ensureNativeApi: () => ({ server: { updateSettings: mocks.saveServer } }),
}));
vi.mock("../../rpc/serverState", async (original) => ({
  ...(await original<typeof import("../../rpc/serverState")>()),
  applySettingsUpdated: (settings: UnifiedSettings) =>
    mocks.settingsStore?.setState({ greetingName: settings.greetingName }),
}));
vi.mock("../../rpc/backendScope.state", async (original) => ({
  ...(await original<typeof import("../../rpc/backendScope.state")>()),
  isBoundBackendWindow: () => mocks.bound,
}));
vi.mock("../../lib/openLink", () => ({ openLinkFromClick: mocks.openLink }));
vi.mock("../ui/toast", () => ({ toastManager: { add: mocks.toast } }));

import { recordWsConnectionClosed, recordWsConnectionOpened } from "../../rpc/wsConnectionState";
import { useStore } from "../../stores/main";
import { useWelcomeTourStore } from "../../stores/ui/welcomeTour.store";
import { useWhatsNewStore } from "../../stores/ui/whatsNew.store";
import { ExpandedImageOverlay } from "../chat/common/ExpandedImageOverlay";
import {
  publishDatabaseCompactionStatus,
  resetDatabaseCompactionRunState,
} from "../settings/DatabaseCompaction.runState";
import { Sidebar, SidebarProvider, SidebarTrigger } from "../ui/sidebar";
import { openWhatsNewFromHelp } from "./WhatsNewDialog.actions";
import {
  dialogElement,
  NOTES,
  notesFor,
  settle,
  startAsRelease,
  storedRecord,
  storeRecord,
  storeRecordElsewhere,
  WhatsNewApp,
} from "./WhatsNew.browser.fixture";

const SEEN = { lastVersion: "0.5.0", seenNotesVersion: "0.5.0", nameAsked: true };
const appears = () => vi.waitFor(() => expect(dialogElement()).not.toBeNull(), 4_000);
const disappears = () => vi.waitFor(() => expect(dialogElement()).toBeNull(), 4_000);

describe("What's new after an update", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.bound = false;
    mocks.settingsStore!.setState(
      { ...DEFAULT_UNIFIED_SETTINGS, hasSeenFileAccessPrompt: true, greetingName: "Ada" },
      true,
    );
    startAsRelease();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanup();
    document.body.innerHTML = "";
  });

  it("opens once for an existing user and returns only if it was never closed", async () => {
    const first = await render(<WhatsNewApp />);
    await expect.element(page.getByText("Updated to 0.5.0 · 24 December, 2026")).toBeVisible();
    await first.unmount();

    startAsRelease();
    const second = await render(<WhatsNewApp />);
    await appears();
    await page.getByRole("button", { name: "Got it" }).click();
    await disappears();
    await second.unmount();

    startAsRelease();
    await render(<WhatsNewApp />);
    await settle();
    expect(dialogElement()).toBeNull();
  });

  it("names the previous version at the next update", async () => {
    storeRecord(SEEN);
    startAsRelease("0.6.0");
    await render(<WhatsNewApp notes={notesFor("0.6.0")} />);
    await expect
      .element(page.getByText("Updated from 0.5.0 to 0.6.0 · 24 December, 2026"))
      .toBeVisible();
  });

  it("records a new user at once, so finishing the tour and restarting stays quiet", async () => {
    mocks.settingsStore!.setState({ hasSeenFileAccessPrompt: false });
    const first = await render(<WhatsNewApp />);
    await vi.waitFor(() => expect(storedRecord()).toEqual({ ...SEEN, nameAsked: false }));
    mocks.settingsStore!.setState({ hasSeenFileAccessPrompt: true, hasSeenWelcomeTour: true });
    await settle();
    expect(dialogElement()).toBeNull();
    await first.unmount();

    startAsRelease();
    await render(<WhatsNewApp />);
    await settle();
    expect(dialogElement()).toBeNull();
  });

  it("keeps a new user new when the app remounts before the notes load", async () => {
    mocks.settingsStore!.setState({ hasSeenFileAccessPrompt: false });
    const first = await render(<WhatsNewApp notes={null} />);
    await first.unmount();
    mocks.settingsStore!.setState({ hasSeenFileAccessPrompt: true });
    await render(<WhatsNewApp />);
    await settle();
    expect(dialogElement()).toBeNull();
    expect(storedRecord()).toMatchObject({ seenNotesVersion: "0.5.0" });
  });

  it.each([
    [
      "startup",
      () => useStore.setState({ bootstrapComplete: false }),
      () => useStore.setState({ bootstrapComplete: true }),
    ],
    ["a lost connection", () => recordWsConnectionClosed(), () => recordWsConnectionOpened()],
    [
      "the welcome tour",
      () => useWelcomeTourStore.getState().openTour("tour"),
      () => useWelcomeTourStore.getState().closeTour(),
    ],
    [
      "an unknown rebuild status",
      () => resetDatabaseCompactionRunState(),
      () => publishDatabaseCompactionStatus({ state: "idle" } as never),
    ],
    [
      "a running rebuild",
      () => publishDatabaseCompactionStatus({ state: "running" } as never),
      () => publishDatabaseCompactionStatus({ state: "idle" } as never),
    ],
  ])("waits for %s", async (_label, block, clear) => {
    block();
    await render(<WhatsNewApp />);
    await settle();
    expect(dialogElement()).toBeNull();
    clear();
    await appears();
  });

  it("waits while the page is hidden", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await render(<WhatsNewApp />);
    await settle();
    expect(dialogElement()).toBeNull();
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await appears();
  });

  it.each([
    { "data-slot": "dialog-popup" },
    { "data-slot": "alert-dialog-popup" },
    { "data-slot": "command-dialog-popup" },
    { "data-slot": "sheet-popup" },
  ])("waits for an open overlay: %o", async (attributes) => {
    const overlay = document.createElement("div");
    for (const [name, value] of Object.entries(attributes)) overlay.setAttribute(name, value);
    document.body.append(overlay);
    await render(<WhatsNewApp />);
    await settle();
    expect(dialogElement()).toBeNull();
    overlay.remove();
    await appears();
  });

  it("waits for an expanded image", async () => {
    const image = { src: "data:,", name: "Shot" };
    const overlay = await render(
      <ExpandedImageOverlay
        expandedImage={{ images: [image], index: 0 }}
        onClose={() => undefined}
        onNavigate={() => undefined}
      />,
    );
    await render(<WhatsNewApp />);
    await settle();
    expect(dialogElement()).toBeNull();
    await overlay.unmount();
    await appears();
  });

  it("waits for the open mobile sidebar", async () => {
    await page.viewport(500, 800);
    try {
      await render(
        <SidebarProvider>
          <Sidebar>Chats</Sidebar>
          <SidebarTrigger />
        </SidebarProvider>,
      );
      document.querySelector<HTMLElement>('[data-slot="sidebar-trigger"]')!.click();
      await expect.element(page.getByText("Chats", { exact: true })).toBeVisible();
      await render(<WhatsNewApp />);
      await settle();
      expect(dialogElement()).toBeNull();
      await userEvent.keyboard("{Escape}");
      await appears();
    } finally {
      await page.viewport(1280, 720);
    }
  });

  it("does not wait for the desktop sidebar", async () => {
    const sidebar = document.createElement("div");
    sidebar.dataset.slot = "sidebar";
    document.body.append(sidebar);
    await render(<WhatsNewApp />);
    await appears();
  });

  it("closes without writing when another window closed it, but keeps one opened from Help", async () => {
    await render(<WhatsNewApp />);
    await appears();
    storeRecordElsewhere({ ...SEEN, lastVersion: "0.5.1" });
    await disappears();
    expect(storedRecord()).toEqual({ ...SEEN, lastVersion: "0.5.1" });

    await openWhatsNewFromHelp("https://fallback.example", async () => NOTES);
    await appears();
    storeRecordElsewhere(SEEN);
    await settle(400);
    expect(useWhatsNewStore.getState().open).toBe(true);
  });

  it("closes after a remount when another window closed it meanwhile", async () => {
    const first = await render(<WhatsNewApp />);
    await appears();
    await first.unmount();
    storeRecord(SEEN);
    await render(<WhatsNewApp />);
    await disappears();
    expect(useWhatsNewStore.getState().open).toBe(false);
    expect(document.querySelector('[data-slot="dialog-backdrop"]')).toBeNull();
  });

  it("does not open when another window showed the notes while this one waited", async () => {
    await render(<WhatsNewApp />);
    await settle(200);
    storeRecord(SEEN);
    await settle();
    expect(dialogElement()).toBeNull();
  });

  it("never opens or records by itself in a window bound to a remote backend", async () => {
    mocks.bound = true;
    await render(<WhatsNewApp />);
    await settle();
    expect(dialogElement()).toBeNull();
    expect(storedRecord()).toBeNull();
  });

  it("stops waiting when it unmounts", async () => {
    const screen = await render(<WhatsNewApp />);
    await settle(200);
    await screen.unmount();
    await settle();
    expect(useWhatsNewStore.getState().open).toBe(false);
  });
});

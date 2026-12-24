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

import { useWhatsNewStore } from "../../stores/ui/whatsNew.store";
import { ABOUT_CHANGELOG_URL } from "../settings/AboutSettingsSection.links";
import { openWhatsNewFromHelp } from "./WhatsNewDialog.actions";
import {
  dialogElement,
  NOTES,
  startAsRelease,
  storedRecord,
  WhatsNewApp,
} from "./WhatsNew.browser.fixture";

const title = () => page.getByRole("heading", { name: "What's new in bigbud" });

describe("What's new dialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.settingsStore!.setState(
      { ...DEFAULT_UNIFIED_SETTINGS, hasSeenFileAccessPrompt: true, greetingName: "Ada" },
      true,
    );
    startAsRelease();
  });
  afterEach(async () => {
    await cleanup();
    document.body.innerHTML = "";
  });

  it.each([
    ["Got it", () => page.getByRole("button", { name: "Got it" }).click()],
    ["the close button", () => page.getByRole("button", { name: "Close" }).click()],
    ["Escape", () => userEvent.keyboard("{Escape}")],
    ["Full changelog", () => page.getByRole("button", { name: "Full changelog" }).click()],
  ])("records the notes as seen when closed with %s", async (_label, close) => {
    await render(<WhatsNewApp />);
    await expect.element(title()).toBeVisible();
    expect(storedRecord()).toBeNull();
    await close();
    await vi.waitFor(() => expect(dialogElement()).toBeNull());
    expect(storedRecord()).toEqual({
      lastVersion: "0.5.0",
      seenNotesVersion: "0.5.0",
      nameAsked: true,
    });
  });

  it("starts focus on the title and ignores a click outside", async () => {
    await render(<WhatsNewApp />);
    await expect.element(title()).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    document
      .querySelector<HTMLElement>('[data-slot="dialog-viewport"]')!
      .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    document.querySelector<HTMLElement>('[data-slot="dialog-viewport"]')!.click();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(useWhatsNewStore.getState().open).toBe(true);
  });

  it("expands a highlight by keyboard, described by its always-visible summary", async () => {
    await render(<WhatsNewApp />);
    const trigger = page.getByRole("button", { name: "Meet bigbud voice" });
    await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
    await expect
      .element(trigger)
      .toHaveAccessibleDescription("Talk through your work. Press Tab to insert.");
    expect(document.body.textContent).not.toContain("Speech becomes text.");
    (trigger.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(trigger).toHaveAttribute("aria-expanded", "true");
    await expect.element(page.getByText("Speech becomes text.")).toBeVisible();
  });

  it("opens the full changelog on the website", async () => {
    await render(<WhatsNewApp />);
    await page.getByRole("button", { name: "Full changelog" }).click();
    expect(mocks.openLink).toHaveBeenCalledExactlyOnceWith(ABOUT_CHANGELOG_URL);
  });

  it("closes before opening a link, which carries the leaving arrow", async () => {
    let openWhenLinkOpened: boolean | null = null;
    mocks.openLink.mockImplementation(() => {
      openWhenLinkOpened = useWhatsNewStore.getState().open;
    });
    await render(<WhatsNewApp />);
    await page.getByRole("button", { name: "Meet bigbud voice" }).click();
    const link = page.getByRole("link", { name: "the voice guide" });
    expect(link.element().firstElementChild?.tagName.toLowerCase()).toBe("svg");
    await link.click();
    expect(mocks.openLink).toHaveBeenCalledWith("https://bigbud.app/docs/#voice");
    expect(openWhenLinkOpened).toBe(false);
  });

  it("renders no raw HTML, images or unsafe links", async () => {
    await render(<WhatsNewApp />);
    await page.getByRole("button", { name: "More Reliable Every Day" }).click();
    await expect.element(page.getByText("Stop means stop.")).toBeVisible();
    const dialog = dialogElement()!;
    expect(dialog.querySelector("[data-raw], img, a[href^='javascript']")).toBeNull();
    expect(dialog.textContent).toContain("Unsafe");
  });

  it("fits a 320 px wide window with the footer in view", async () => {
    await page.viewport(320, 480);
    try {
      await render(<WhatsNewApp />);
      await expect.element(title()).toBeVisible();
      await page.getByRole("button", { name: "Meet bigbud voice" }).click();
      await new Promise((resolve) => setTimeout(resolve, 400));
      const dialog = dialogElement()!;
      expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
      const viewport = dialog.querySelector('[data-slot="scroll-area-viewport"]')!;
      expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.clientWidth);
      expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight);
      const gotIt = page.getByRole("button", { name: "Got it" }).element().getBoundingClientRect();
      expect(gotIt.bottom).toBeLessThanOrEqual(window.innerHeight);
    } finally {
      await page.viewport(1280, 720);
    }
  });

  it("is half as wide as the window, but not below its standard width", async () => {
    try {
      await page.viewport(1600, 900);
      await render(<WhatsNewApp />);
      await expect.element(title()).toBeVisible();
      // offsetWidth ignores the opening scale animation.
      expect(dialogElement()!.offsetWidth).toBe(800);
      await page.viewport(800, 900);
      await vi.waitFor(() => expect(dialogElement()!.offsetWidth).toBe(512));
    } finally {
      await page.viewport(1280, 720);
    }
  });

  it("opens from Help without the name card, and records nothing in a dev build", async () => {
    mocks.settingsStore!.setState({ greetingName: "" });
    useWhatsNewStore.setState({ isDev: true });
    await render(<WhatsNewApp />);
    await openWhatsNewFromHelp("https://fallback.example", async () => NOTES);
    await expect.element(page.getByText("Version 0.5.0 · 24 December, 2026")).toBeVisible();
    expect(document.querySelector("input")).toBeNull();
    await page.getByRole("button", { name: "Got it" }).click();
    expect(storedRecord()).toBeNull();
  });

  it("falls back to the website from Help when there are no notes", async () => {
    await openWhatsNewFromHelp("https://fallback.example", async () => null);
    expect(mocks.openLink).toHaveBeenCalledWith("https://fallback.example");
    expect(useWhatsNewStore.getState().open).toBe(false);
  });
});

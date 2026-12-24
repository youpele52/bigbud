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
const field = () => page.getByRole("textbox", { name: "What should bigbud call you?" });
const gotIt = () => page.getByRole("button", { name: "Got it" });
/** A save that stays running until the test settles it. */
function pendingSave() {
  const request = {} as {
    resolve: (settings: UnifiedSettings) => void;
    reject: (error: Error) => void;
  };
  mocks.saveServer.mockReturnValue(
    new Promise<UnifiedSettings>((resolve, reject) => Object.assign(request, { resolve, reject })),
  );
  return request;
}
const isClosed = () => vi.waitFor(() => expect(dialogElement()).toBeNull());

describe("What's new name card", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.settingsStore!.setState(
      { ...DEFAULT_UNIFIED_SETTINGS, hasSeenFileAccessPrompt: true },
      true,
    );
    mocks.saveServer.mockImplementation(async ({ greetingName }: { greetingName: string }) => ({
      ...DEFAULT_UNIFIED_SETTINGS,
      greetingName,
    }));
    startAsRelease();
  });
  afterEach(async () => {
    await cleanup();
    document.body.innerHTML = "";
  });

  it("saves with the button, keeps the dialog open and confirms the name", async () => {
    await render(<WhatsNewApp />);
    await expect.element(page.getByRole("button", { name: "Save" })).toBeDisabled();
    await expect.element(page.getByRole("heading", { name: "What's new in bigbud" })).toHaveFocus();
    await field().fill("  Ada ");
    await page.getByRole("button", { name: "Save" }).click();
    await expect.element(page.getByText("Saved. bigbud will call you Ada.")).toBeVisible();
    expect(mocks.saveServer).toHaveBeenCalledExactlyOnceWith({ greetingName: "Ada" });
    await expect.element(field()).not.toBeInTheDocument();
    expect(useWhatsNewStore.getState().open).toBe(true);
  });

  it("saves with Enter, but not while blank or composing", async () => {
    await render(<WhatsNewApp />);
    await field().click();
    await userEvent.keyboard("{Enter}");
    await field().fill("   ");
    await userEvent.keyboard("{Enter}");
    await field().fill("小雨");
    field()
      .element()
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true }),
      );
    expect(mocks.saveServer).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("Saved.");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Saved. bigbud will call you 小雨.")).toBeVisible();
  });

  it("keeps the typed name when saving fails", async () => {
    mocks.saveServer.mockRejectedValue(new Error("Offline"));
    await render(<WhatsNewApp />);
    await field().fill("Ada");
    await page.getByRole("button", { name: "Save" }).click();
    await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
    await expect.element(field()).toHaveValue("Ada");
    expect(document.body.textContent).not.toContain("Saved.");
  });

  it.each([
    ["Got it", () => gotIt().click()],
    ["the close button", () => page.getByRole("button", { name: "Close" }).click()],
    ["Escape", () => userEvent.keyboard("{Escape}")],
    ["Full changelog", () => page.getByRole("button", { name: "Full changelog" }).click()],
    [
      "a note link",
      async () => {
        await page.getByRole("button", { name: "Meet bigbud voice" }).click();
        await page.getByRole("link", { name: "the voice guide" }).click();
      },
    ],
  ])("saves a typed name when closed with %s", async (_label, close) => {
    await render(<WhatsNewApp />);
    await field().fill("Ada");
    await close();
    await isClosed();
    expect(mocks.saveServer).toHaveBeenCalledExactlyOnceWith({ greetingName: "Ada" });
    expect(storedRecord()).toEqual(SEEN);
  });

  it("closing during a save sends one request and reports one failure", async () => {
    const request = pendingSave();
    await render(<WhatsNewApp />);
    await field().fill("Ada");
    await page.getByRole("button", { name: "Save" }).click();
    await gotIt().click();
    await isClosed();
    request.reject(new Error("Offline"));
    await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
    expect(mocks.saveServer).toHaveBeenCalledTimes(1);
  });

  it("reports a failure of the save that closing started", async () => {
    mocks.saveServer.mockRejectedValue(new Error("Offline"));
    await render(<WhatsNewApp />);
    await field().fill("Ada");
    await gotIt().click();
    await isClosed();
    await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
    expect(mocks.saveServer).toHaveBeenCalledTimes(1);
    expect(storedRecord()).toEqual(SEEN);
  });

  it("another window cannot close the dialog during a save", async () => {
    const request = pendingSave();
    await render(<WhatsNewApp />);
    await field().fill("Ada");
    await page.getByRole("button", { name: "Save" }).click();
    storeRecordElsewhere(SEEN);
    await settle(400);
    expect(useWhatsNewStore.getState().open).toBe(true);
    request.resolve({ ...DEFAULT_UNIFIED_SETTINGS, greetingName: "Ada" });
    await expect.element(page.getByText("Saved. bigbud will call you Ada.")).toBeVisible();
  });

  it("goes away when a name arrives from elsewhere, unless one is being typed", async () => {
    const screen = await render(<WhatsNewApp />);
    await expect.element(field()).toBeVisible();
    mocks.settingsStore!.setState({ greetingName: "Grace" });
    await expect.element(field()).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain("Saved.");
    await screen.unmount();

    mocks.settingsStore!.setState({ greetingName: "" });
    startAsRelease();
    await render(<WhatsNewApp />);
    await field().fill("Ada");
    mocks.settingsStore!.setState({ greetingName: "Grace" });
    await expect.element(field()).toHaveValue("Ada");
    await field().fill("");
    await settle(200);
    await expect.element(field()).toBeVisible();
    await field().fill("Ada");
    await gotIt().click();
    await vi.waitFor(() => expect(mocks.saveServer).toHaveBeenCalledWith({ greetingName: "Ada" }));
  });

  it("never asks again after being ignored, even at the next release", async () => {
    const first = await render(<WhatsNewApp />);
    await expect.element(field()).toBeVisible();
    await gotIt().click();
    await isClosed();
    expect(mocks.saveServer).not.toHaveBeenCalled();
    await first.unmount();

    startAsRelease("0.6.0");
    await render(<WhatsNewApp notes={notesFor("0.6.0")} />);
    await expect.element(gotIt()).toBeVisible();
    await expect.element(field()).not.toBeInTheDocument();
  });

  it("asks again if bigbud quit while the dialog was open", async () => {
    const first = await render(<WhatsNewApp />);
    await expect.element(field()).toBeVisible();
    await first.unmount();
    startAsRelease();
    await render(<WhatsNewApp />);
    await expect.element(field()).toBeVisible();
  });

  it("opening from Help does not use up the offer", async () => {
    storeRecord({ ...SEEN, nameAsked: false });
    const first = await render(<WhatsNewApp />);
    await openWhatsNewFromHelp("https://fallback.example", async () => NOTES);
    await expect.element(gotIt()).toBeVisible();
    await expect.element(field()).not.toBeInTheDocument();
    await gotIt().click();
    await isClosed();
    await first.unmount();

    startAsRelease("0.6.0");
    await render(<WhatsNewApp notes={notesFor("0.6.0")} />);
    await expect.element(field()).toBeVisible();
  });

  it("an old tab closing after a newer version still ends the offer", async () => {
    await render(<WhatsNewApp />);
    await expect.element(field()).toBeVisible();
    const newer = { lastVersion: "0.6.0-beta.1", seenNotesVersion: null, nameAsked: false };
    storeRecordElsewhere(newer);
    await gotIt().click();
    await isClosed();
    expect(storedRecord()).toEqual({ ...newer, nameAsked: true });
  });

  it("another window cannot close a dialog holding an unsaved name", async () => {
    await render(<WhatsNewApp />);
    await field().fill("Ada");
    storeRecordElsewhere(SEEN);
    await settle(400);
    expect(useWhatsNewStore.getState().open).toBe(true);
    await expect.element(field()).toHaveValue("Ada");
  });
});

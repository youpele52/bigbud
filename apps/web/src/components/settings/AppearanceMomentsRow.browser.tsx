import "../../index.css";

import { DEFAULT_SERVER_SETTINGS } from "@bigbud/contracts/core/settings.ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

const mocks = vi.hoisted(() => ({ updateSettings: vi.fn() }));
vi.mock("../../rpc/nativeApi", async (original) => ({
  ...(await original<typeof import("../../rpc/nativeApi")>()),
  ensureNativeApi: () => ({ server: { updateSettings: mocks.updateSettings } }),
}));

import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { resetServerStateForTests, setServerConfigSnapshot } from "../../rpc/serverState";
import { createGreetingServerConfig } from "../chat/common/ChatGreeting.integration.fixture";
import { AppearanceSettingsPanel } from "./AppearanceSettingsPanel";
import { SETTINGS_SEARCH_ITEMS } from "./SettingsSidebarNav.items";

beforeEach(() => {
  resetServerStateForTests();
  setServerConfigSnapshot(createGreetingServerConfig());
  mocks.updateSettings.mockImplementation(async (patch: { moments: string }) => ({
    ...DEFAULT_SERVER_SETTINGS,
    greetingName: "Youpele",
    ...patch,
  }));
});

afterEach(() => {
  vi.clearAllMocks();
  resetServerStateForTests();
});

it("saves Moments as a server setting and resets it to On", async () => {
  const view = await render(
    <AppAtomRegistryProvider>
      <AppearanceSettingsPanel />
    </AppAtomRegistryProvider>,
  );
  try {
    const select = page.getByLabelText("Moments preference");
    await expect.element(select).toHaveTextContent("On");
    await select.click();
    await page.getByRole("option", { name: "Still only", exact: true }).click();
    expect(mocks.updateSettings).toHaveBeenCalledWith({ moments: "still" });
    await expect.element(select).toHaveTextContent("Still only");
    await page.getByRole("button", { name: "Reset moments to default" }).click();
    expect(mocks.updateSettings).toHaveBeenLastCalledWith({ moments: "on" });
    await expect.element(select).toHaveTextContent("On");
  } finally {
    await view.unmount();
  }
});

it("keeps the previous value when saving fails", async () => {
  mocks.updateSettings.mockRejectedValueOnce(new Error("offline"));
  const view = await render(
    <AppAtomRegistryProvider>
      <AppearanceSettingsPanel />
    </AppAtomRegistryProvider>,
  );
  try {
    const select = page.getByLabelText("Moments preference");
    await select.click();
    await page.getByRole("option", { name: "Off", exact: true }).click();
    await vi.waitFor(() => expect(mocks.updateSettings).toHaveBeenCalledOnce());
    await expect.element(select).toHaveTextContent("On");
  } finally {
    await view.unmount();
  }
});

it("is findable from settings search", () => {
  expect(SETTINGS_SEARCH_ITEMS.some((item) => item.label === "Moments")).toBe(true);
});

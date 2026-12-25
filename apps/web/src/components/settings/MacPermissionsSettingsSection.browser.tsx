import "../../index.css";

import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { DEFAULT_SERVER_SETTINGS, type DesktopBridge } from "@bigbud/contracts";
import type { DesktopSystemPermissionsStatus } from "@bigbud/contracts/server/ipc.desktopSystemPermissions.ts";
import type { VoiceState } from "@bigbud/contracts/voice";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { __resetNativeApiForTests } from "../../rpc/nativeApi";
import { resetServerStateForTests, setServerConfigSnapshot } from "../../rpc/serverState";
import { useVoiceStore } from "../../stores/voice/voice.store";
import { FileAccessLevelChoice } from "../file-access/FileAccessLevelChoice";
import { AiSettingsPanel } from "./AiSettingsPanel";
import { ComputerUseAccessSettingsSection } from "./ComputerUseAccessSettingsSection";
import { MacPermissionsSettingsSection } from "./MacPermissionsSettingsSection";
import { SettingsSearchProvider } from "./SettingsSearch.context";
import { VoicePasteAccessNotice } from "./VoicePasteAccessNotice";
import { VoiceSettingsPanel } from "./VoiceSettingsPanel";

let status: DesktopSystemPermissionsStatus;
const open = vi.fn(async () => true);

function useMac() {
  status = {
    accessibility: "denied",
    screenRecording: "granted",
    microphone: "granted",
    accessibilityPageName: "System & App Protection Override",
  };
  window.desktopBridge = {
    getSystemPermissions: async () => status,
    openSystemPermission: open,
    voice: { command: vi.fn(async () => undefined) },
  } as unknown as DesktopBridge;
}

function renderPage(page: React.ReactNode, entry = "/") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={queryClient}>
          <AppAtomRegistryProvider>{page}</AppAtomRegistryProvider>
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: [entry] }),
  });
  return { router, view: render(<RouterProvider router={router} />) };
}

const headings = () =>
  Array.from(document.querySelectorAll("h2"), (heading) => heading.textContent?.trim());

afterEach(() => {
  delete window.desktopBridge;
  open.mockClear();
  resetServerStateForTests();
  __resetNativeApiForTests();
  useVoiceStore.setState({ state: null, available: false, error: null });
});

it("shows live access, explains a stale entry and opens the right page", async () => {
  useMac();
  const view = await renderPage(<MacPermissionsSettingsSection />).view;
  await expect.element(view.getByText(/Not allowed/)).toBeVisible();
  await expect.element(view.getByText(/System & App Protection Override/)).toBeVisible();
  await expect.element(view.getByText(/Remove bigbud there with −/)).toBeVisible();
  await view.getByRole("button", { name: "Open Accessibility settings" }).click();
  expect(open).toHaveBeenCalledWith("accessibility");

  status = { ...status, accessibility: "granted" };
  window.dispatchEvent(new Event("focus"));
  await expect.element(view.getByText(/Not allowed/)).not.toBeInTheDocument();
  await expect.element(view.getByText(/Remove bigbud there with −/)).not.toBeInTheDocument();
});

it("orders AI settings and shows macOS permissions only in the macOS app", async () => {
  useMac();
  setServerConfigSnapshot({
    settings: DEFAULT_SERVER_SETTINGS,
    providers: [],
    keybindings: [],
    issues: [],
  } as never);
  const mac = await renderPage(<AiSettingsPanel />).view;
  await expect
    .element(mac.getByRole("heading", { name: "macOS permissions" }).first())
    .toBeVisible();
  expect(headings()).toEqual([
    "Text generation",
    "Computer Use",
    "Agent Access",
    "File Access",
    "macOS permissions",
    "Delegated threads",
  ]);
  await mac.unmount();

  // The test browser itself may run on a Mac: without the desktop bridge nothing is macOS-only.
  delete window.desktopBridge;
  const other = await renderPage(<AiSettingsPanel />).view;
  await expect.element(other.getByRole("heading", { name: "File Access" })).toBeVisible();
  expect(headings()).not.toContain("macOS permissions");
  expect(document.body.textContent).not.toMatch(/macOS|System Settings/);
});

it("links the dictation warning to the section only while Accessibility is missing", async () => {
  useMac();
  const { router, view: pending } = renderPage(<VoicePasteAccessNotice />);
  const view = await pending;
  await expect
    .element(view.getByText(/Allow Accessibility to paste into other apps/))
    .toBeVisible();
  const navigate = vi.spyOn(router, "navigate").mockResolvedValue(undefined);
  await view.getByRole("button", { name: "Go to macOS permissions" }).click();
  expect(navigate).toHaveBeenCalledWith(
    expect.objectContaining({ to: "/settings/ai", hash: "macos-permissions" }),
  );
  status = { ...status, accessibility: "granted" };
  window.dispatchEvent(new Event("focus"));
  await expect.element(view.getByText(/cannot currently confirm safe text/)).toBeVisible();
});

it("clears the driver's pending approval when the user returns with access", async () => {
  useMac();
  let granted = false;
  window.desktopBridge!.getComputerUsePermissionsStatus = async () => ({
    runtimeAvailable: true,
    granted,
    message: null,
    pendingHostAccessibilityApproval: !granted,
    permissions: [{ name: "accessibility", granted }],
  });
  const view = await renderPage(<ComputerUseAccessSettingsSection />).view;
  await expect.element(view.getByText(/Waiting for Accessibility approval/)).toBeVisible();
  granted = true;
  window.dispatchEvent(new Event("focus"));
  await expect
    .element(view.getByText(/Waiting for Accessibility approval/))
    .not.toBeInTheDocument();
});

it("stays visible when linked to during an unrelated settings search", async () => {
  useMac();
  const section = (
    <SettingsSearchProvider query="desktop automation" terms={["AI"]}>
      <MacPermissionsSettingsSection />
    </SettingsSearchProvider>
  );
  const view = await renderPage(section, "/#macos-permissions").view;
  await expect
    .element(view.getByRole("button", { name: "Open Microphone settings" }))
    .toBeVisible();
});

it("mentions macOS folder prompts in the welcome tour only in the macOS app", async () => {
  const choice = <FileAccessLevelChoice value="unrestricted" onChange={() => {}} />;
  const other = await renderPage(choice).view;
  await expect.element(other.getByText(/You can change this anytime/)).toBeVisible();
  expect(document.body.textContent).not.toContain("macOS");
  await other.unmount();
  useMac();
  const mac = await renderPage(choice).view;
  await expect.element(mac.getByText(/macOS asks you to confirm/)).toBeVisible();
});

it("labels the Voice permissions row as macOS", async () => {
  useMac();
  useVoiceStore.setState({
    available: true,
    state: {
      preferences: { enabled: true },
      status: "idle",
      models: [],
      devices: [],
    } as never as VoiceState,
  });
  const view = await renderPage(<VoiceSettingsPanel />).view;
  await expect.element(view.getByRole("heading", { name: "Permissions" })).toBeVisible();
  await expect.element(view.getByText("macOS", { exact: true })).toBeVisible();
  await expect.element(view.getByText("Needs access: Accessibility.")).toBeVisible();
});

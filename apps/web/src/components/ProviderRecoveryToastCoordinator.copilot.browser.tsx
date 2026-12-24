import "~/index.css";
import type { NativeApi, ServerProvider } from "@bigbud/contracts";
import { INCOMPATIBLE_COPILOT_MESSAGE } from "@bigbud/contracts/server/copilotRuntime";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

const mocks = vi.hoisted(() => ({ providers: [] as Array<unknown>, navigate: vi.fn() }));
vi.mock("../rpc/serverState", () => ({ useServerProviders: () => mocks.providers }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  useParams: () => null,
  useRouter: () => router,
}));
const router = {
  routesByPath: { "/settings/providers": {} },
  navigate: async (options: unknown) => mocks.navigate(options),
};
vi.mock("./useModelDiscoveryToasts", () => ({ useModelDiscoveryToasts: () => undefined }));
vi.mock("./useOpencodeRetainedHistoryToast", () => ({
  useOpencodeRetainedHistoryToast: () => undefined,
}));

import { ProviderRecoveryToastCoordinator } from "./ProviderRecoveryToastCoordinator";
import { ensureCopilotRuntimeForChat } from "./chat/provider/copilotRuntime.guard";
import { INCOMPATIBLE_COPILOT_TITLE } from "./chat/provider/copilotRuntime.incompatible";
import { ToastProvider, toastManager } from "./ui/toast";

const copilot: ServerProvider = {
  provider: "copilot",
  enabled: true,
  installed: true,
  version: "1.0.113",
  status: "error",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-23T12:00:00.000Z",
  initialProbeComplete: true,
  message: INCOMPATIBLE_COPILOT_MESSAGE,
  failure: { classification: "user-action-required", reason: "unsupported-version" },
  models: [],
  slashCommands: [],
  skills: [],
};

// The toast store must be subscribed before the coordinator's mount effect adds its toast.
async function mountCoordinator() {
  await render(<ToastProvider />);
  await render(<ProviderRecoveryToastCoordinator />);
}

const visibleTitles = () =>
  Array.from(document.querySelectorAll('[data-slot="toast-title"]')).map(
    (node) => node.textContent,
  );

afterEach(() => {
  toastManager.close();
  mocks.providers = [];
  mocks.navigate.mockReset();
});

it("shows one Copilot toast when a blocked send meets the coordinator's incompatible notice", async () => {
  mocks.providers = [copilot];
  await mountCoordinator();
  await expect.element(page.getByText(INCOMPATIBLE_COPILOT_TITLE)).toBeVisible();

  const api = {
    server: {
      copilotRuntime: async () => ({ available: true, compatibility: "incompatible" }),
    },
  } as unknown as NativeApi;
  const openSettings = vi.fn();
  await expect(ensureCopilotRuntimeForChat(api, openSettings)).resolves.toBe(false);
  await new Promise((resolve) => setTimeout(resolve, 50));

  expect(visibleTitles()).toEqual([INCOMPATIBLE_COPILOT_TITLE]);
  expect(visibleTitles()).not.toContain("Some providers need your attention");
  await expect.element(page.getByText(INCOMPATIBLE_COPILOT_MESSAGE)).toBeVisible();

  await page.getByRole("button", { name: "Open Copilot settings" }).click();
  expect(openSettings).toHaveBeenCalledTimes(1);
  expect(mocks.navigate).not.toHaveBeenCalled();
});

it("routes the coordinator's own action to Copilot settings", async () => {
  mocks.providers = [copilot];
  await mountCoordinator();
  await page.getByRole("button", { name: "Open Copilot settings" }).click();
  expect(mocks.navigate).toHaveBeenCalledWith({
    href: "/settings/providers?providers=%5B%22copilot%22%5D",
  });
});

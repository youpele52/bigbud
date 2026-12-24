import "../../index.css";
import type { ReactNode } from "react";
import type {
  CopilotRuntimeInput,
  CopilotRuntimeState,
} from "@bigbud/contracts/server/copilotRuntime";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { SidebarCopilotRuntime } from "./SidebarCopilotRuntime";
import { CopilotRuntimeSettings } from "../settings/CopilotRuntimeSettings";
import { ensureCopilotRuntimeForChat } from "../chat/provider/copilotRuntime.guard";

const mocks = vi.hoisted(() => ({
  request: vi.fn<(input: CopilotRuntimeInput) => Promise<CopilotRuntimeState>>(),
  navigate: vi.fn(),
}));
vi.mock("../../rpc/nativeApi", () => ({
  ensureNativeApi: () => ({
    server: { copilotRuntime: mocks.request, refreshProviders: async () => undefined },
  }),
  readNativeApi: () => ({ server: { copilotRuntime: mocks.request } }),
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => mocks.navigate,
}));
let state: CopilotRuntimeState;
const clients: QueryClient[] = [];
beforeEach(() => {
  state = {
    available: true,
    source: "configured",
    path: null,
    version: "1.0.113",
    installedSizeBytes: null,
    managed: [],
    activeLeases: 0,
    onboarding: false,
    pinnedVersion: "1.0.103",
    job: null,
    error: null,
    diagnostic: null,
    compatibility: "incompatible",
  };
  mocks.request.mockReset();
  mocks.navigate.mockReset();
  mocks.request.mockImplementation(async () => state);
});
afterEach(() => {
  clients.splice(0).forEach((client) => client.clear());
  vi.restoreAllMocks();
});
async function mount(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  return render(<QueryClientProvider client={client}>{children}</QueryClientProvider>);
}

describe("incompatible Copilot runtime", () => {
  it("shows an incompatible environment runtime in amber, points to the environment variable, and never prompts setup", async () => {
    state = { ...state, path: "/env/copilot", configuredFromEnvironment: true };
    // COPILOT_CLI_PATH only applies while the saved setting keeps the default binary name.
    const screen = await mount(
      <>
        <SidebarCopilotRuntime />
        <CopilotRuntimeSettings customPath="copilot" onClearPath={vi.fn()} />
      </>,
    );
    try {
      const notice = page.getByText(
        "Copilot 1.0.113 at /env/copilot doesn't work with this version of bigbud.",
      );
      await expect.element(notice).toBeVisible();
      expect(notice.element().closest(".text-warning")).not.toBeNull();
      await expect
        .element(
          page.getByText(
            "This path comes from the COPILOT_CLI_PATH environment variable. Remove it from your environment, then restart bigbud.",
          ),
        )
        .toBeVisible();
      await expect
        .element(page.getByRole("button", { name: "Clear custom path" }))
        .not.toBeInTheDocument();
      await expect
        .element(page.getByRole("button", { name: /^(Install|Update)/ }))
        .not.toBeInTheDocument();
      expect(await ensureCopilotRuntimeForChat()).toBe(false);
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
      expect(mocks.request.mock.calls.every(([input]) => input.action === "status")).toBe(true);
      await expect
        .element(page.getByText("install bigbud's managed Copilot", { exact: false }))
        .not.toBeInTheDocument();
    } finally {
      await screen.unmount();
    }
  });

  it("asks to clear an incompatible saved custom path instead of offering Install or Update", async () => {
    const clear = vi.fn();
    state = {
      ...state,
      path: "/custom/copilot",
      managed: [
        {
          path: "/managed/package/copilot",
          directory: "/managed",
          version: "1.0.103",
          target: "darwin-arm64",
          sizeBytes: 181811714,
        },
      ],
    };
    // The saved path wins over both COPILOT_CLI_PATH and the managed copy.
    const screen = await mount(
      <CopilotRuntimeSettings customPath="/custom/copilot" onClearPath={clear} />,
    );
    try {
      const hint = page.getByText("Clear the custom path to use bigbud's managed Copilot.");
      await expect.element(hint).toBeVisible();
      expect(hint.element().closest(".text-warning")).not.toBeNull();
      await expect
        .element(page.getByRole("button", { name: /^(Install|Update)/ }))
        .not.toBeInTheDocument();
      await expect
        .element(page.getByText("COPILOT_CLI_PATH", { exact: false }))
        .not.toBeInTheDocument();
      await page.getByRole("button", { name: "Clear custom path" }).click();
      expect(clear).toHaveBeenCalledOnce();
      expect(mocks.request.mock.calls.every(([input]) => input.action === "status")).toBe(true);
    } finally {
      await screen.unmount();
    }
  });
});

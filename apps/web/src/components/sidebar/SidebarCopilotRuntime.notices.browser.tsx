import "../../index.css";
import type {
  CopilotRuntimeInput,
  CopilotRuntimeJob,
  CopilotRuntimeState,
} from "@bigbud/contracts/server/copilotRuntime";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { SidebarCopilotRuntime } from "./SidebarCopilotRuntime";
import { copilotRuntimeQueryKey } from "../../hooks/useCopilotRuntime";

const mocks = vi.hoisted(() => ({
  request: vi.fn<(input: CopilotRuntimeInput) => Promise<CopilotRuntimeState>>(),
}));
vi.mock("../../rpc/nativeApi", () => ({
  ensureNativeApi: () => ({
    server: { copilotRuntime: mocks.request, refreshProviders: async () => undefined },
  }),
  readNativeApi: () => ({ server: { copilotRuntime: mocks.request } }),
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

let state: CopilotRuntimeState;
const clients: QueryClient[] = [];
const job = (phase: CopilotRuntimeJob["phase"]): CopilotRuntimeJob => ({
  id: "job-1",
  operation: "install",
  phase,
  version: "1.0.129",
  transferredBytes: 0,
  totalBytes: 0,
  error: phase === "error" ? "Download failed" : null,
});
beforeEach(() => {
  state = {
    available: true,
    source: "managed",
    path: "/managed/copilot",
    version: "1.0.129",
    installedSizeBytes: null,
    managed: [],
    activeLeases: 0,
    onboarding: false,
    pinnedVersion: "1.0.129",
    job: null,
    error: null,
    diagnostic: null,
  };
  mocks.request.mockReset();
  // Mirrors the server: acknowledging a job ID hides that job from every later status read.
  mocks.request.mockImplementation(async (input) => {
    if (input.action === "acknowledge" && input.jobId === state.job?.id)
      state = { ...state, job: null };
    return state;
  });
});
afterEach(() => {
  clients.splice(0).forEach((client) => client.clear());
  vi.restoreAllMocks();
});
/** Each mount is a fresh renderer, like a reload or an app restart. */
async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  const screen = await render(
    <QueryClientProvider client={client}>
      <SidebarCopilotRuntime />
    </QueryClientProvider>,
  );
  return { screen, client };
}

describe("finished Copilot runtime notices", () => {
  it("shows success only to the window that watched the install, never after a reload", async () => {
    state = { ...state, job: job("downloading") };
    const first = await mount();
    try {
      await expect.element(page.getByText("Downloading Copilot")).toBeVisible();
      state = { ...state, job: job("installed") };
      first.client.setQueryData(copilotRuntimeQueryKey, state);
      await expect.element(page.getByText("Copilot installed")).toBeVisible();
    } finally {
      await first.screen.unmount();
    }
    const reloaded = await mount();
    try {
      await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith({ action: "status" }));
      await expect.element(page.getByText("Copilot installed")).not.toBeInTheDocument();
    } finally {
      await reloaded.screen.unmount();
    }
  });

  it("persists Dismiss on the server so a failure stays hidden after a reload", async () => {
    state = { ...state, job: job("error") };
    const first = await mount();
    try {
      await expect.element(page.getByText("Download failed")).toBeVisible();
      await userEvent.click(page.getByRole("button", { name: "Dismiss" }));
      await vi.waitFor(() =>
        expect(mocks.request).toHaveBeenCalledWith({ action: "acknowledge", jobId: "job-1" }),
      );
      await expect.element(page.getByText("Download failed")).not.toBeInTheDocument();
    } finally {
      await first.screen.unmount();
    }
    const reloaded = await mount();
    try {
      await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith({ action: "status" }));
      await expect.element(page.getByText("Download failed")).not.toBeInTheDocument();
    } finally {
      await reloaded.screen.unmount();
    }
  });

  it("keeps an undismissed failure visible after a reload so Retry stays reachable", async () => {
    state = { ...state, job: job("error") };
    const { screen } = await mount();
    try {
      await expect.element(page.getByText("Download failed")).toBeVisible();
      await expect.element(page.getByRole("button", { name: "Retry" })).toBeVisible();
    } finally {
      await screen.unmount();
    }
  });
});

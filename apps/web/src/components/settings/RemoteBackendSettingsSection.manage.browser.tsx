import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useRemoteAccessStore } from "../../stores/remoteAccess/remoteAccess.store";

const DEFAULT_PORT = "ssh:host=box&user=me&transport=agent";
const ALT_PORT = "ssh:host=box&user=me&port=2222&transport=agent";

const fixture = vi.hoisted(() => ({
  projects: [] as Array<Record<string, unknown>>,
  list: vi.fn(),
  details: vi.fn(),
  stop: vi.fn(),
  toast: vi.fn(),
  openWindow: vi.fn(),
  location: { pathname: "/settings/remote", hash: "" },
}));
vi.mock("../../stores/main/main.store", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useStore: (select: (state: { projects: typeof fixture.projects }) => unknown) =>
    select({ projects: fixture.projects }),
}));
vi.mock("../../rpc/nativeApi", () => ({
  readNativeApi: () => ({ server: { listRemoteBackendRelayProfiles: fixture.list } }),
}));
vi.mock("../../rpc/wsRpcClient", () => ({
  getWsRpcClient: () => ({
    server: { getRemoteBackendDetails: fixture.details, stopRemoteBackend: fixture.stop },
  }),
}));
vi.mock("../ui/toast", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  toastManager: { add: fixture.toast },
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useLocation: () => fixture.location,
  useNavigate: () => vi.fn(),
}));

import { RemoteBackendSettingsSection } from "./RemoteBackendSettingsSection";

const project = (id: string, target: string) => ({
  id,
  name: id,
  cwd: "/work",
  workspaceExecutionTargetId: target,
  defaultModelSelection: null,
  scripts: [],
});
const profile = (profileId: string) => ({
  profileId,
  label: "me@box",
  identity: {
    authority: { authorityId: "a".repeat(32), keyFingerprint: "k", keyEpoch: 1 },
    installationFingerprint: "f",
  },
});
const details = (profileId: string, port: string | undefined, runState: string) => ({
  profileId,
  label: "me@box",
  executionTargetId: port ? ALT_PORT : DEFAULT_PORT,
  host: { host: "box", user: "me", ...(port ? { port } : {}) },
  version: port ? "0.4.1" : "0.4.0",
  bootEnabled: !port,
  installedAt: "2026-11-17T00:00:00.000Z",
  runState,
});
const summary = { currentVersion: "0.4.0", pendingVersion: null, fallbackVersion: null };

beforeEach(() => {
  vi.resetAllMocks();
  fixture.projects = [project("Main", DEFAULT_PORT), project("Alt", ALT_PORT)];
  // Same user@host label on both profiles: only host identity with the port can match them.
  fixture.list.mockResolvedValue({
    availability: "available",
    profiles: [profile("rb-alt"), profile("rb-main")],
  });
  fixture.details.mockResolvedValue({
    backends: [details("rb-main", undefined, "running"), details("rb-alt", "2222", "unknown")],
  });
  fixture.openWindow.mockResolvedValue({ status: "opened" });
  window.desktopBridge = { openRemoteBackendWindow: fixture.openWindow } as never;
  useRemoteAccessStore.setState({
    remoteConnections: { [DEFAULT_PORT]: summary, [ALT_PORT]: summary },
    verifiedExecutionTargetIds: {},
    disconnectedExecutionTargetIds: {},
    executionTargetChecks: {},
  });
});
afterEach(() => {
  delete (window as { desktopBridge?: unknown }).desktopBridge;
});

const hostBlock = (name: string) =>
  page.getByTestId("remote-backend-host").filter({ hasText: name });

describe("Settings → Remote backend management", () => {
  it("matches each host to its backend by port and shows version, state and boot", async () => {
    await render(<RemoteBackendSettingsSection platform="MacIntel" />);
    await expect
      .element(hostBlock("Main").getByText(/v0\.4\.0 · Running · Starts when the server boots/u))
      .toBeVisible();
    await expect
      .element(hostBlock("Alt").getByText(/v0\.4\.1 · Status not checked · Doesn't start at boot/u))
      .toBeVisible();
    expect(fixture.details).toHaveBeenCalledWith({ refresh: false });
    await hostBlock("Alt").getByRole("button", { name: "Open remote backend" }).click();
    expect(fixture.openWindow).toHaveBeenCalledWith("rb-alt");
  });

  it("checks one host's status on request", async () => {
    await render(<RemoteBackendSettingsSection platform="MacIntel" />);
    await hostBlock("Alt").getByRole("button", { name: "Check status" }).click();
    await vi.waitFor(() =>
      expect(fixture.details).toHaveBeenCalledWith({ refresh: true, profileId: "rb-alt" }),
    );
  });

  it("stops a running backend with a success toast; Stop is off once stopped", async () => {
    fixture.stop.mockResolvedValue({ profileId: "rb-main", runState: "stopped" });
    await render(<RemoteBackendSettingsSection platform="MacIntel" />);
    const stop = hostBlock("Main").getByRole("button", { name: "Stop", exact: true });
    await expect.element(stop).toBeEnabled();
    fixture.details.mockResolvedValue({
      backends: [details("rb-main", undefined, "stopped"), details("rb-alt", "2222", "unknown")],
    });
    await stop.click();
    expect(fixture.stop).toHaveBeenCalledWith({ profileId: "rb-main" });
    await vi.waitFor(() =>
      expect(fixture.toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "success", title: expect.stringContaining("Stopped") }),
      ),
    );
    await expect.element(stop).toBeDisabled();
    await expect.element(hostBlock("Main").getByText(/· Stopped ·/u)).toBeVisible();
  });

  it("a failed stop raises an error toast with the server's reason", async () => {
    fixture.stop.mockRejectedValue({ code: "failed", message: "The backend did not stop." });
    await render(<RemoteBackendSettingsSection platform="MacIntel" />);
    await hostBlock("Main").getByRole("button", { name: "Stop", exact: true }).click();
    await vi.waitFor(() =>
      expect(fixture.toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", description: "The backend did not stop." }),
      ),
    );
  });
});

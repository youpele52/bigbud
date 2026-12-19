import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useRemoteAccessStore } from "../../stores/remoteAccess/remoteAccess.store";

const AGENT = "ssh:host=healthy&transport=agent";
const OTHER = "ssh:host=second&transport=agent";
const OFFLINE = "ssh:host=offline&transport=agent";

const fixture = vi.hoisted(() => ({
  projects: [] as Array<Record<string, unknown>>,
  requestConnect: vi.fn(),
  accessCheck: vi.fn(),
  list: vi.fn(),
  setup: vi.fn(),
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
  getWsRpcClient: () => ({ server: { setupRemoteBackend: fixture.setup } }),
}));
vi.mock("../../stores/remoteAccess/remoteTargetActions.connection", () => ({
  requestConnect: fixture.requestConnect,
}));
vi.mock("../../hooks/useRemoteExecutionAccessGate.access", () => ({
  beginRemoteExecutionTargetAccessCheck: fixture.accessCheck,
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
const profile = (profileId: string, label: string) => ({
  profileId,
  label,
  identity: {
    authority: { authorityId: "a".repeat(32), keyFingerprint: "k", keyEpoch: 1 },
    installationFingerprint: "f",
  },
});
const summary = { currentVersion: "0.4.0", pendingVersion: null, fallbackVersion: null };

beforeEach(() => {
  vi.resetAllMocks();
  fixture.location = { pathname: "/settings/remote", hash: "" };
  fixture.projects = [project("VPS", AGENT)];
  fixture.list.mockResolvedValue({ availability: "setup-required", profiles: [] });
  fixture.openWindow.mockResolvedValue({ status: "opened" });
  window.desktopBridge = { openRemoteBackendWindow: fixture.openWindow } as never;
  useRemoteAccessStore.setState({
    remoteConnections: { [AGENT]: summary, [OTHER]: summary },
    verifiedExecutionTargetIds: {},
    disconnectedExecutionTargetIds: {},
    executionTargetChecks: {},
  });
});
afterEach(() => {
  delete (window as { desktopBridge?: unknown }).desktopBridge;
});

const MAC = "MacIntel";

describe("Settings → Remote backend", () => {
  it("points to adding a remote workspace when there are no hosts", async () => {
    fixture.projects = [];
    await render(<RemoteBackendSettingsSection platform={MAC} />);
    await expect.element(page.getByText(/Add a remote workspace first/u)).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Learn more" })).toBeVisible();
  });

  it("keeps the section on Windows and says it is not available yet", async () => {
    await render(<RemoteBackendSettingsSection platform="Win32" />);
    await expect.element(page.getByText("Remote backend", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Not available on Windows yet.")).toBeVisible();
    expect(fixture.list).not.toHaveBeenCalled();
    expect(page.getByRole("button", { name: "Install" }).elements()).toHaveLength(0);
  });

  it("installs on a connected host with the explicit boot choice", async () => {
    fixture.setup.mockResolvedValue({ profileId: "rb-1", authority: {}, status: "enabled" });
    await render(<RemoteBackendSettingsSection platform={MAC} />);
    await expect.element(page.getByText("Install remote backend on VPS?")).toBeVisible();
    await expect
      .element(page.getByTestId("remote-backend-host").getByText("healthy", { exact: true }))
      .toHaveClass(/font-mono/);
    await page.getByText("Start when the server boots").click();
    fixture.list.mockResolvedValue({
      availability: "available",
      profiles: [profile("rb-1", "healthy")],
    });
    await page.getByRole("button", { name: "Install", exact: true }).click();
    expect(fixture.setup).toHaveBeenCalledWith({
      executionTargetId: AGENT,
      requestId: expect.stringMatching(/^[a-f0-9-]{36}$/u),
      enableBoot: true,
    });
    const status = page.getByRole("status");
    await expect.element(status).toMatchTextContent("starts when the server boots");
    await expect.element(status).toHaveClass(/text-success-foreground/);
    await expect
      .element(page.getByText("Installed · starts when the server boots · 1 workspace"))
      .toBeVisible();
  });

  it("shows a failed install in red with the server's message", async () => {
    fixture.setup.mockRejectedValue(
      Object.assign(new Error("Install the remote agent on it first."), {
        code: "approval-required",
      }),
    );
    await render(<RemoteBackendSettingsSection platform={MAC} />);
    await page.getByRole("button", { name: "Install", exact: true }).click();
    const alert = page.getByRole("alert");
    await expect.element(alert).toMatchTextContent("Install the remote agent on it first.");
    await expect.element(alert).toHaveClass(/text-destructive-foreground/);
  });

  it("opens the bound window for an installed backend", async () => {
    fixture.list.mockResolvedValue({
      availability: "available",
      profiles: [profile("rb-1", "healthy")],
    });
    // A generated title ("folder (user@host)") is not a Display name: the address is the name.
    fixture.projects = [project("work (healthy)", AGENT)];
    await render(<RemoteBackendSettingsSection platform={MAC} />);
    await expect.element(page.getByText("Installed · 1 workspace")).toBeVisible();
    const card = page.getByTestId("remote-backend-host");
    await expect.element(card.getByText("healthy", { exact: true })).toHaveClass(/font-medium/);
    expect(card.getByText("healthy", { exact: true }).elements()).toHaveLength(1);
    await page.getByRole("button", { name: "Open remote backend" }).click();
    expect(fixture.openWindow).toHaveBeenCalledWith("rb-1");
  });

  it("lists disconnected hosts with Connect only, and shows Install once connected", async () => {
    fixture.projects = [project("VPS", AGENT), project("Two", OTHER), project("Off", OFFLINE)];
    useRemoteAccessStore.setState({ disconnectedExecutionTargetIds: { [OFFLINE]: true } });
    await render(<RemoteBackendSettingsSection platform={MAC} />);
    const connected = page.getByTestId("remote-backend-host");
    await expect.element(connected.nth(0)).toMatchTextContent("healthy");
    await expect.element(connected.nth(1)).toMatchTextContent("second");
    expect(connected.elements()).toHaveLength(2);
    const group = page.getByTestId("disconnected-hosts");
    await expect.element(group).not.toHaveAttribute("open");
    await page.getByText("Show 1 disconnected host", { exact: true }).click();
    const offline = group.getByTestId("disconnected-host");
    await expect.element(offline).toMatchTextContent("offline");
    expect(offline.getByRole("button").elements()).toHaveLength(1);
    expect(group.getByRole("checkbox").elements()).toHaveLength(0);
    expect(group.getByText(/Install remote backend/u).elements()).toHaveLength(0);
    await offline.getByRole("button", { name: "Connect Off" }).click();
    expect(fixture.requestConnect).toHaveBeenCalledWith("Off");
    useRemoteAccessStore.setState({
      disconnectedExecutionTargetIds: {},
      verifiedExecutionTargetIds: { [OFFLINE]: true },
    });
    await expect.element(page.getByTestId("disconnected-hosts")).not.toBeInTheDocument();
    await expect.element(page.getByText("Install remote backend on Off?")).toBeVisible();
    expect(connected.elements()).toHaveLength(3);
  });

  it("shows only the explainer and the collapsed group when every host is offline", async () => {
    fixture.projects = [project("Off", OFFLINE)];
    useRemoteAccessStore.setState({ remoteConnections: {} });
    await render(<RemoteBackendSettingsSection platform={MAC} />);
    await expect.element(page.getByText("Show 1 disconnected host")).toBeVisible();
    await expect.element(page.getByTestId("disconnected-hosts")).not.toHaveAttribute("open");
    await expect.element(page.getByText("No connected hosts")).not.toBeInTheDocument();
    await page.getByText("Show 1 disconnected host").click();
    await page.getByRole("button", { name: "Connect Off" }).click();
    expect(fixture.accessCheck).toHaveBeenCalledWith({ executionTargetId: OFFLINE, cwd: "/work" });
  });

  it("scrolls to and highlights the section for #remote-backend", async () => {
    fixture.location = { pathname: "/settings/remote", hash: "remote-backend" };
    await render(<RemoteBackendSettingsSection platform={MAC} />);
    const section = document.getElementById("remote-backend")!;
    await expect.poll(() => section.hasAttribute("data-settings-highlighted")).toBe(true);
  });

  it("keeps the boot choice inside the Install row, left of the button", async () => {
    await render(<RemoteBackendSettingsSection platform={MAC} />);
    const row = page.getByTestId("remote-backend-host").getByTestId("settings-action-row");
    await expect.element(row).toMatchTextContent(/Installs bigbud in ~\/.bigbud\/backend/u);
    await expect.element(row.getByText("Start when the server boots")).toBeVisible();
    const element = row.element();
    expect(element.className).not.toMatch(/border-t/u);
    const checkbox = element.querySelector("[role='checkbox']")!;
    const install = [...element.querySelectorAll("button")].find(
      (button) => button.textContent === "Install",
    )!;
    expect(
      checkbox.compareDocumentPosition(install) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

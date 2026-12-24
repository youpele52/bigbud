import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useRemoteAccessStore } from "../../stores/remoteAccess/remoteAccess.store";
import { RemoteAgentManagementSection } from "./RemoteAgentManagementSection";

const AGENT = "ssh:host=healthy&transport=agent";
const DIRECT = "ssh:host=direct&auth=ssh-key&transport=direct-ssh";
const OFFLINE = "ssh:host=aaa-offline&transport=agent";

const fixture = vi.hoisted(() => ({
  requestConnect: vi.fn(),
  accessCheck: vi.fn(),
  loadAll: vi.fn(),
  install: vi.fn(),
  installAndConnect: vi.fn(),
  manual: vi.fn(),
  remove: vi.fn(),
  projects: [] as Array<Record<string, unknown>>,
}));
vi.mock("../../stores/main/main.store", async (importOriginal) => ({
  // Keep the real selectors: `stores/main/index` re-exports them through the edit actions.
  ...(await importOriginal<Record<string, unknown>>()),
  useStore: (select: (state: { projects: typeof fixture.projects }) => unknown) =>
    select({ projects: fixture.projects }),
}));
vi.mock("../../routes/-__root.bounded-bootstrap.projects", () => ({
  loadAllProjectCatalog: fixture.loadAll,
}));
vi.mock("../../rpc/nativeApi", () => ({
  readNativeApi: () => ({
    orchestration: {},
    server: {
      installRemoteAgent: fixture.install,
      getRemoteAgentManualInstall: fixture.manual,
      removeRemoteAgent: fixture.remove,
    },
  }),
}));
vi.mock("../../stores/remoteAccess/remoteTargetActions.connection", () => ({
  requestConnect: fixture.requestConnect,
}));
vi.mock("../../hooks/useRemoteExecutionAccessGate.access", () => ({
  beginRemoteExecutionTargetAccessCheck: fixture.accessCheck,
}));
vi.mock("../sidebar/Sidebar.remoteWorkspaceAgentInstall", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sidebar/Sidebar.remoteWorkspaceAgentInstall")>()),
  installAndConnectRemoteAgent: fixture.installAndConnect,
}));
vi.mock("../sidebar/SidebarRemoteAgentInstallDialog", () => ({
  SidebarRemoteAgentInstallDialog: ({ request }: { request: unknown }) =>
    request ? <p>Explicit stage and connect dialog</p> : null,
}));

const project = (id: string, target: string) => ({
  id,
  name: id,
  cwd: "/work",
  workspaceExecutionTargetId: target,
  defaultModelSelection: null,
  scripts: [],
});
/**
 * No stylesheet loads in these tests, so Base UI's unstyled inert layer sits over the open dialog
 * and intercepts pointer hits; dispatch the click to the dialog control directly.
 */
function clickInDialog(element: Element) {
  element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
}

const summary = { currentVersion: "0.4.0", pendingVersion: null, fallbackVersion: null };

beforeEach(() => {
  vi.resetAllMocks();
  fixture.loadAll.mockResolvedValue(undefined);
  fixture.projects = [project("VPS", AGENT)];
  useRemoteAccessStore.setState({
    remoteConnections: { [AGENT]: summary },
    verifiedExecutionTargetIds: {},
    disconnectedExecutionTargetIds: {},
    executionTargetChecks: {},
  });
});

describe("Settings → Remote agents", () => {
  it.each(["deferred", "uncertain"])(
    "shows a %s replacement without claiming failure or activation",
    async (outcome) => {
      fixture.install.mockResolvedValue({
        outcome,
        message: `${outcome}: remote operation has not confirmed activation.`,
      });
      await render(<RemoteAgentManagementSection />);
      await page.getByRole("button", { name: "Replace now", exact: true }).click();
      await expect
        .element(page.getByRole("status"))
        .toMatchTextContent(`${outcome}: remote operation has not confirmed activation.`);
    },
  );

  it("exposes the manual command, replacement with cleanup status and Finish install", async () => {
    fixture.install.mockResolvedValue({
      outcome: "active",
      cleanupDeferred: true,
      message:
        "Agent 1 is active. Cleanup of older builds is deferred while live work still uses them.",
    });
    fixture.manual.mockResolvedValue({
      version: "1",
      command: "curl -fsSL https://bigbud.app/download/v1/remote-agent | BIGBUD_AGENT_VERSION=1 sh",
      scriptUrl: "https://bigbud.app/download/v1/remote-agent",
      releaseScriptUrl: "https://github.com/youpele52/bigbud/releases/download/v1/remote-agent.sh",
      inboxRelativePath: "~/.bigbud/agent/inbox",
    });
    await render(<RemoteAgentManagementSection />);
    await expect.element(page.getByText("Remote agent · Agent 0.4.0 · 1 workspace")).toBeVisible();
    await page.getByRole("button", { name: "Replace now", exact: true }).click();
    expect(fixture.install).toHaveBeenCalledWith({ executionTargetId: AGENT, replace: true });
    await expect
      .element(page.getByRole("status"))
      .toMatchTextContent("Cleanup of older builds is deferred");
    await page.getByRole("button", { name: /remote command/i }).click();
    await expect.element(page.getByText(/download\/v1\/remote-agent \|/)).toBeVisible();
    await page.getByRole("button", { name: "Finish install", exact: true }).click();
    await expect.element(page.getByText("Explicit stage and connect dialog")).toBeVisible();
  });

  it("lists disconnected hosts compactly with Connect only, then shows actions once connected", async () => {
    fixture.projects = [
      project("Offline", OFFLINE),
      project("VPS", AGENT),
      project("Plain", DIRECT),
    ];
    useRemoteAccessStore.setState({
      verifiedExecutionTargetIds: { [DIRECT]: true, [OFFLINE]: true },
      disconnectedExecutionTargetIds: { [OFFLINE]: true },
    });
    await render(<RemoteAgentManagementSection />);
    const rows = page.getByTestId("remote-agent-host");
    await expect.element(rows.nth(0)).toMatchTextContent("direct");
    await expect.element(rows.nth(1)).toMatchTextContent("healthy");
    expect(rows.elements()).toHaveLength(2);
    // The workspace Display name heads the card; the address sits under it in monospace.
    await expect.element(rows.nth(1).getByText("VPS", { exact: true })).toHaveClass(/font-medium/);
    await expect
      .element(rows.nth(1).getByText("healthy", { exact: true }))
      .toHaveClass(/font-mono/);
    await expect.element(page.getByText("Disconnected hosts", { exact: true })).toBeVisible();
    const group = page.getByTestId("disconnected-hosts");
    await expect.element(group).not.toHaveAttribute("open");
    await page.getByText("Show 1 disconnected host", { exact: true }).click();
    await expect.element(group).toHaveAttribute("open");
    const offline = group.getByTestId("disconnected-host");
    await expect.element(offline.getByText("Offline", { exact: true })).toBeVisible();
    await expect.element(offline).toMatchTextContent("aaa-offline");
    await expect
      .element(offline.getByText("aaa-offline", { exact: true }).last())
      .toHaveClass(/font-mono/);
    expect(offline.getByRole("button").elements()).toHaveLength(1);
    expect(group.getByTestId("remote-agent-host").elements()).toHaveLength(0);
    await offline.getByRole("button", { name: "Connect Offline" }).click();
    // A host the user disconnected reconnects through the sidebar's requestConnect.
    expect(fixture.requestConnect).toHaveBeenCalledWith("Offline");
    useRemoteAccessStore.setState({ disconnectedExecutionTargetIds: {} });
    await expect.element(page.getByTestId("disconnected-hosts")).not.toBeInTheDocument();
    await expect
      .element(rows.nth(0).getByRole("button", { name: "Replace now", exact: true }))
      .toBeEnabled();
    expect(rows.elements()).toHaveLength(3);
  });

  it("runs the access check for a host that never connected, with no extra empty line", async () => {
    fixture.projects = [project("Plain", DIRECT)];
    useRemoteAccessStore.setState({ remoteConnections: {} });
    await render(<RemoteAgentManagementSection />);
    await expect.element(page.getByText("No connected hosts")).not.toBeInTheDocument();
    await page.getByText("Show 1 disconnected host", { exact: true }).click();
    expect(page.getByRole("button", { name: "Install agent" }).elements()).toHaveLength(0);
    await page.getByRole("button", { name: "Connect Plain" }).click();
    expect(fixture.accessCheck).toHaveBeenCalledWith({ executionTargetId: DIRECT, cwd: "/work" });
    useRemoteAccessStore.setState({ verifiedExecutionTargetIds: { [DIRECT]: true } });
    await expect
      .element(page.getByRole("button", { name: "Install agent", exact: true }))
      .toBeEnabled();
  });

  it("shows removal only after a confirmed install on a verified Direct SSH host", async () => {
    fixture.projects = [project("Plain", DIRECT)];
    fixture.installAndConnect.mockResolvedValue({ message: "Agent installed.", warning: false });
    fixture.remove.mockResolvedValue({
      outcome: "removed",
      disconnected: 0,
      switchedWorkspaceIds: [],
    });
    useRemoteAccessStore.setState({
      remoteConnections: {},
      verifiedExecutionTargetIds: { [DIRECT]: true },
    });
    await render(<RemoteAgentManagementSection />);
    const card = page.getByTestId("remote-agent-host");
    const remove = card.getByRole("button", { name: "Remove agent", exact: true });
    const install = card.getByRole("button", { name: "Install agent", exact: true });
    await expect.element(card).toMatchTextContent("Not checked");
    await expect.element(remove).not.toBeInTheDocument();
    await expect.element(card.getByText(/Deletes .* on this host/)).not.toBeInTheDocument();
    await install.click();
    await expect.element(remove).toBeEnabled();
    await remove.click();
    clickInDialog(
      page.getByRole("alertdialog").getByRole("button", { name: "Remove agent" }).element(),
    );
    await expect.element(card).toMatchTextContent("Direct SSH · Not installed");
    await expect
      .element(card)
      .toMatchTextContent("Removed. Reconnect over SSH or the remote agent.");
    await expect.element(remove).not.toBeInTheDocument();
    await expect.element(card.getByText(/Deletes .* on this host/)).not.toBeInTheDocument();
    await expect.element(install).toBeEnabled();
  });

  it("does not assume an agent is installed from the saved connection method", async () => {
    useRemoteAccessStore.setState({
      remoteConnections: {},
      verifiedExecutionTargetIds: { [AGENT]: true },
    });
    await render(<RemoteAgentManagementSection />);
    const card = page.getByTestId("remote-agent-host");
    await expect.element(card).toMatchTextContent("Remote agent · Not checked");
    await expect
      .element(card.getByRole("button", { name: "Remove agent", exact: true }))
      .not.toBeInTheDocument();
  });

  it("confirms removal with the Direct SSH switch on and lists blockers in amber", async () => {
    fixture.remove.mockResolvedValue({
      outcome: "blocked",
      blockers: [{ kind: "terminal", label: "Terminal in /work" }],
    });
    await render(<RemoteAgentManagementSection />);
    await page.getByRole("button", { name: "Remove agent", exact: true }).click();
    await expect
      .element(page.getByRole("checkbox", { name: "Switch these workspaces to Direct SSH" }))
      .toBeChecked();
    clickInDialog(
      page.getByRole("alertdialog").getByRole("button", { name: "Remove agent" }).element(),
    );
    expect(fixture.remove).toHaveBeenCalledWith({
      executionTargetId: AGENT,
      switchWorkspacesToDirectSsh: true,
    });
    const status = page.getByRole("status");
    await expect.element(status).toMatchTextContent("Nothing was removed.");
    await expect.element(status).toMatchTextContent("Terminal in /work");
    await expect.element(status).toHaveClass(/text-warning-foreground/);
  });

  it("reports a removal in green and marks the host disconnected", async () => {
    fixture.remove.mockResolvedValue({
      outcome: "removed",
      disconnected: 1,
      switchedWorkspaceIds: ["VPS"],
    });
    await render(<RemoteAgentManagementSection />);
    await page.getByRole("button", { name: "Remove agent", exact: true }).click();
    const toggle = page.getByRole("checkbox", { name: "Switch these workspaces to Direct SSH" });
    clickInDialog(page.getByText("Switch these workspaces to Direct SSH").element());
    await expect.element(toggle).not.toBeChecked();
    clickInDialog(
      page.getByRole("alertdialog").getByRole("button", { name: "Remove agent" }).element(),
    );
    expect(fixture.remove).toHaveBeenCalledWith({
      executionTargetId: AGENT,
      switchWorkspacesToDirectSsh: false,
    });
    const status = page.getByRole("status");
    await expect
      .element(status)
      .toMatchTextContent("Removed. Reconnect over SSH or the remote agent.");
    await expect.element(status).toHaveClass(/text-success-foreground/);
    expect(useRemoteAccessStore.getState().disconnectedExecutionTargetIds[AGENT]).toBe(true);
  });

  it("puts each described action in a row, text left and button right", async () => {
    fixture.manual.mockResolvedValue(null);
    await render(<RemoteAgentManagementSection />);
    const card = page.getByTestId("remote-agent-host");
    const rows = card.getByTestId("settings-action-row");
    await expect.element(rows.first()).toBeVisible();
    const buttons = rows.elements().map((row) => row.querySelector("button")?.textContent);
    expect(buttons).toEqual(["Update", "Replace now", "Remove agent", "Finish install"]);
    const update = rows.first();
    await expect.element(update).toMatchTextContent(/Downloads and verifies the newest agent/u);
    // The description comes before the button in the row's DOM: text left, control right.
    const updateRow = update.element();
    const text = updateRow.querySelector("p")!;
    const button = updateRow.querySelector("button")!;
    expect(text.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(text.closest("button")).toBeNull();
    // One block per host: no dividers between its rows, one divider between hosts.
    for (const row of rows.elements()) expect(row.className).not.toMatch(/border-t/u);
    expect(card.element().className).toMatch(/border-t/u);
    // The undescribed "Copy remote command" stays a plain left-aligned button outside the rows.
    const unlabelled = card.getByTestId("unlabelled-actions");
    await expect.element(unlabelled.getByRole("button", { name: /remote command/i })).toBeVisible();
    expect(unlabelled.element().closest("[data-testid='settings-action-row']")).toBeNull();
    expect(unlabelled.element().className).not.toMatch(/border-t/u);
  });

  it("loads every page of the remote project catalog so no saved host is missing", async () => {
    await render(<RemoteAgentManagementSection />);
    await vi.waitFor(() =>
      expect(fixture.loadAll).toHaveBeenCalledWith(expect.objectContaining({ scope: "remote" })),
    );
  });
});

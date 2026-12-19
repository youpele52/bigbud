import "../../index.css";

import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  list: vi.fn(),
  setup: vi.fn(),
  openWindow: vi.fn(),
  listSshConfigHosts: vi.fn(),
}));
vi.mock("../../rpc/nativeApi", () => ({
  readNativeApi: () => ({
    server: {
      listRemoteBackendRelayProfiles: fixture.list,
      listSshConfigHosts: fixture.listSshConfigHosts,
    },
  }),
  ensureNativeApi: () => ({ server: { listSshConfigHosts: fixture.listSshConfigHosts } }),
}));
vi.mock("../../rpc/wsRpcClient", () => ({
  getWsRpcClient: () => ({ server: { setupRemoteBackend: fixture.setup } }),
}));

import {
  createDefaultRemoteWorkspaceDraft,
  type RemoteWorkspaceDraft,
} from "./Sidebar.remoteWorkspaces.logic";
import { SidebarRemoteWorkspaceDialog } from "./SidebarRemoteWorkspaceDialog";
import {
  EXISTING_CHATS_NOTE,
  NEW_WORKSPACE_ON_SERVER_NOTE,
  PROVIDER_RUNS_WITH_BIGBUD_NOTE,
} from "./SidebarRemoteWorkspaceDialog.runtime";

const ADVANCED = "Advanced";
const AGENT_TARGET = "ssh:host=dev-1&auth=ssh-key&transport=agent";

const draft = (overrides: Partial<RemoteWorkspaceDraft> = {}): RemoteWorkspaceDraft => ({
  ...createDefaultRemoteWorkspaceDraft("manual"),
  host: "dev-1",
  workspaceRoot: "/srv/app",
  ...overrides,
});

async function mount(
  props: { mode?: "add" | "edit"; draft?: RemoteWorkspaceDraft } = {},
  onOpenChange = vi.fn(),
) {
  await render(
    <SidebarRemoteWorkspaceDialog
      mode={props.mode ?? "add"}
      open
      draft={props.draft ?? draft()}
      fieldErrors={{}}
      error={null}
      verificationMessage={null}
      isSubmitting={false}
      isVerifying={false}
      onOpenChange={onOpenChange}
      onFieldChange={vi.fn()}
      onAdoptConnectionSource={vi.fn()}
      onRequestUnlock={vi.fn()}
      onSubmit={vi.fn()}
    />,
  );
  return onOpenChange;
}

async function chooseServer() {
  await page.getByRole("button", { name: ADVANCED, exact: true }).click();
  await page.getByRole("button", { name: /^On the server/u }).click();
}

beforeEach(() => {
  vi.resetAllMocks();
  fixture.listSshConfigHosts.mockResolvedValue({ machineName: "mac", hosts: [], sources: [] });
  fixture.list.mockResolvedValue({ availability: "setup-required", profiles: [] });
  fixture.openWindow.mockResolvedValue({ status: "opened" });
  window.desktopBridge = { openRemoteBackendWindow: fixture.openWindow } as never;
});
afterEach(() => {
  delete (window as { desktopBridge?: unknown }).desktopBridge;
});

describe("Remote workspace dialog — Advanced", () => {
  it("starts collapsed and expands to both runtime choices", async () => {
    await mount();
    const trigger = page.getByRole("button", { name: ADVANCED, exact: true });
    await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
    await expect.element(page.getByText("Where bigbud runs")).not.toBeInTheDocument();
    await expect.element(page.getByText("Authentication", { exact: true })).toBeVisible();
    await trigger.click();
    const bigbud = page.getByRole("group", { name: "Where bigbud runs" });
    await expect.element(bigbud.getByRole("button").first()).toMatchTextContent("On this computer");
    await expect
      .element(bigbud.getByRole("button").first())
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .element(page.getByRole("group", { name: "Where the AI provider runs" }))
      .toBeVisible();
    expect(fixture.list).not.toHaveBeenCalled();
    // Manual mode keeps connection and authentication inline: only Where it runs is grouped.
    expect(page.getByRole("button", { name: /Advanced/u }).elements()).toHaveLength(1);
    await expect.element(page.getByRole("region", { name: "Where it runs" })).toBeVisible();
    await expect.element(page.getByRole("region", { name: "Connection" })).not.toBeInTheDocument();
  });

  it("opens on its own when editing a workspace with non-default values", async () => {
    await mount({ mode: "edit", draft: draft({ providerRuntimeLocation: "remote" }) });
    await expect
      .element(page.getByRole("button", { name: ADVANCED, exact: true }))
      .toHaveAttribute("aria-expanded", "true");
    await expect.element(page.getByRole("group", { name: "Where bigbud runs" })).toBeVisible();
  });

  it("offers Install when the host has no backend, and locks the provider choice", async () => {
    fixture.setup.mockReturnValue(new Promise(() => {}));
    await mount();
    await chooseServer();
    await expect.element(page.getByText("Not installed on dev-1")).toBeVisible();
    await expect.element(page.getByText(NEW_WORKSPACE_ON_SERVER_NOTE)).toBeVisible();
    await expect.element(page.getByText(PROVIDER_RUNS_WITH_BIGBUD_NOTE)).toBeVisible();
    await expect
      .element(page.getByRole("group", { name: "Where the AI provider runs" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Open remote backend" })).toBeDisabled();
    await page.getByRole("button", { name: "Install", exact: true }).click();
    expect(fixture.setup).toHaveBeenCalledWith({
      executionTargetId: AGENT_TARGET,
      requestId: expect.stringMatching(/^[a-f0-9-]{36}$/u),
      enableBoot: false,
    });
    const status = page.getByRole("status");
    await expect.element(status).toMatchTextContent("Installing the remote backend");
    await expect.element(status).toHaveClass(/text-info-foreground/);
  });

  it("opens the installed backend's window from the footer and closes the dialog", async () => {
    fixture.list.mockResolvedValue({
      availability: "available",
      profiles: [{ profileId: "rb-1", label: "dev-1" }],
    });
    const onOpenChange = await mount();
    await chooseServer();
    await expect.element(page.getByText(/Installed on dev-1/u)).toBeVisible();
    await page.getByRole("button", { name: "Open remote backend" }).click();
    expect(fixture.openWindow).toHaveBeenCalledWith("rb-1");
    await vi.waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("tells an existing workspace that its chats stay on this computer", async () => {
    await mount({ mode: "edit" });
    await chooseServer();
    await expect.element(page.getByText(EXISTING_CHATS_NOTE)).toBeVisible();
  });
});

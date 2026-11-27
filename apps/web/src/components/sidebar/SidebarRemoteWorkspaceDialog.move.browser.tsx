import "../../index.css";

import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectId } from "@bigbud/contracts/core/baseSchemas.ts";

const fixture = vi.hoisted(() => ({
  list: vi.fn(),
  details: vi.fn(),
  convert: vi.fn(),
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
  getWsRpcClient: () => ({
    server: { getRemoteBackendDetails: fixture.details, convertWorkspaceMode: fixture.convert },
  }),
}));

import { createDefaultRemoteWorkspaceDraft } from "./Sidebar.remoteWorkspaces.logic";
import { SidebarRemoteWorkspaceDialog } from "./SidebarRemoteWorkspaceDialog";
import { EXISTING_CHATS_NOTE } from "./SidebarRemoteWorkspaceDialog.advanced";

const PROJECT = "project-1" as ProjectId;

async function mountEdit(port = "2222") {
  const onOpenChange = vi.fn();
  await render(
    <SidebarRemoteWorkspaceDialog
      mode="edit"
      editingProjectId={PROJECT}
      open
      draft={{
        ...createDefaultRemoteWorkspaceDraft("manual"),
        host: "dev-1",
        username: "me",
        port,
        workspaceRoot: "/srv/app",
      }}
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
  await page
    .getByRole("button", { name: "Advanced: where bigbud and the AI provider run" })
    .click();
  await page.getByRole("button", { name: /^On the server/u }).click();
  return onOpenChange;
}

const profile = (profileId: string) => ({ profileId, label: "me@dev-1" });
const backend = (profileId: string, port?: string) => ({
  profileId,
  label: "me@dev-1",
  executionTargetId: "ssh:x",
  host: { host: "dev-1", user: "me", ...(port ? { port } : {}) },
  version: "0.4.1",
  bootEnabled: false,
  installedAt: "2026-11-17T00:00:00.000Z",
  runState: "running",
});

beforeEach(() => {
  vi.resetAllMocks();
  fixture.listSshConfigHosts.mockResolvedValue({ machineName: "mac", hosts: [], sources: [] });
  fixture.list.mockResolvedValue({
    availability: "available",
    profiles: [profile("rb-22"), profile("rb-2222")],
  });
  fixture.details.mockResolvedValue({
    backends: [backend("rb-22"), backend("rb-2222", "2222")],
  });
  fixture.openWindow.mockResolvedValue({ status: "opened" });
  window.desktopBridge = { openRemoteBackendWindow: fixture.openWindow } as never;
});
afterEach(() => {
  delete (window as { desktopBridge?: unknown }).desktopBridge;
});

describe("Remote workspace dialog — move an existing workspace to the server", () => {
  it("converts the folder, then opens the port-matched backend on it", async () => {
    fixture.convert.mockResolvedValue({
      outcome: "converted",
      mode: "remote-runtime",
      workspaceRoot: "/srv/app",
    });
    const onOpenChange = await mountEdit();
    await expect.element(page.getByText(EXISTING_CHATS_NOTE)).toBeVisible();
    await page.getByRole("button", { name: "Move to the server" }).click();
    expect(fixture.convert).toHaveBeenCalledWith({
      projectId: PROJECT,
      targetMode: "remote-runtime",
    });
    await vi.waitFor(() =>
      expect(fixture.openWindow).toHaveBeenCalledWith("rb-2222", { workspacePath: "/srv/app" }),
    );
    await vi.waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("keeps the dialog open with the server's reason when the folder is busy", async () => {
    fixture.convert.mockRejectedValue({
      code: "busy",
      message: "Conversion needs this folder to be idle: thread 't' has a running turn.",
    });
    const onOpenChange = await mountEdit("22");
    await page.getByRole("button", { name: "Move to the server" }).click();
    await expect.element(page.getByText(/has a running turn/u)).toBeVisible();
    expect(fixture.openWindow).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("needs the backend installed first: Move stays disabled without a matching profile", async () => {
    fixture.details.mockResolvedValue({ backends: [backend("rb-22")] });
    fixture.list.mockResolvedValue({ availability: "available", profiles: [profile("rb-22")] });
    await mountEdit("2222");
    await expect.element(page.getByText("Not installed on dev-1")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Move to the server" })).toBeDisabled();
    expect(fixture.convert).not.toHaveBeenCalled();
  });
});

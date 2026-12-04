import "../../index.css";

import { ProjectId } from "@bigbud/contracts";
import { page } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

import { useStore } from "../../stores/main";
import type { Project } from "../../models/types";

vi.mock("@tanstack/react-router", async () => {
  const actual =
    await vi.importActual<typeof import("@tanstack/react-router")>("@tanstack/react-router");
  return { ...actual, useNavigate: () => vi.fn() };
});

vi.mock("../../hooks/useHandleNewThread", () => ({
  useHandleNewThread: () => ({ handleNewThread: vi.fn() }),
}));

vi.mock("../../hooks/useSettings", () => ({
  useSettings: () => ({ sidebarThreadSortOrder: "updated" }),
}));

import BranchToolbarProjectMenu from "./BranchToolbarProjectMenu";
import { BranchToolbarPanelLayout } from "./BranchToolbar.panel";
import { RemoteTargetDialogsHost } from "../remote/RemoteTargetDialogsHost";
import { useRemoteTargetActionsStore } from "../../stores/remoteAccess/remoteTargetActions.store";
import { useRemoteAccessStore } from "../../stores/remoteAccess/remoteAccess.store";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { setBackendScope } from "../../rpc/backendScope.state";
import {
  recordWsConnectionOpened,
  resetWsConnectionStateForTests,
} from "../../rpc/wsConnectionState";

const activeProject = {
  id: ProjectId.makeUnsafe("project-side-chat-selector"),
  name: "Selector project",
} as Project;

describe("BranchToolbarProjectMenu", () => {
  afterEach(async () => {
    await cleanup();
    document.body.innerHTML = "";
    useStore.setState({ projects: [], threads: [] });
    useRemoteTargetActionsStore.setState({ pendingReconnect: null, pendingDisconnect: null });
  });

  it("opens the existing project menu from the narrow panel overflow", async () => {
    useStore.setState({ projects: [activeProject], threads: [] });
    await render(
      <div style={{ width: 400 }}>
        <BranchToolbarPanelLayout
          project={
            <BranchToolbarProjectMenu activeProject={activeProject} activeThreadId={undefined} />
          }
          worktree={null}
          branch={<button>Branch</button>}
          sync={<button>Fetch</button>}
        />
      </div>,
    );
    await page.getByRole("button", { name: "More repository and worktree options" }).click();
    await page.getByRole("button", { name: "Selector project" }).click();
    await expect.element(page.getByRole("menuitem", { name: "Add new project" })).toBeVisible();
  });

  it("mounts with a stable standard-thread store snapshot", async () => {
    useStore.setState({ projects: [activeProject], threads: [] });

    await render(
      <BranchToolbarProjectMenu activeProject={activeProject} activeThreadId={undefined} />,
    );

    await expect.element(page.getByText("Selector project")).toBeInTheDocument();
  });

  it("shows Reconnect and Disconnect after an SSH workspace's threads and confirms from the global host", async () => {
    const remote = {
      id: ProjectId.makeUnsafe("project-remote-picker"),
      name: "Remote box",
      cwd: "/srv/app",
      workspaceExecutionTargetId: "ssh:host=ice-2-kg&user=root&auth=password",
    } as Project;
    useStore.setState({ projects: [activeProject, remote], threads: [] });

    await render(
      <>
        <BranchToolbarProjectMenu activeProject={activeProject} activeThreadId={undefined} />
        <RemoteTargetDialogsHost />
      </>,
    );
    await page.getByRole("button", { name: "Selector project" }).click();
    await page.getByRole("menuitem", { name: "Remote box" }).hover();
    const reconnect = page.getByRole("menuitem", { name: "Reconnect" });
    await expect.element(reconnect).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Disconnect" })).toBeVisible();
    const items = Array.from(document.querySelectorAll('[role="menuitem"]')).map(
      (item) => item.textContent?.trim() ?? "",
    );
    expect(items.indexOf("No recent threads")).toBeLessThan(items.indexOf("Reconnect"));
    expect(items.indexOf("Reconnect")).toBeLessThan(items.indexOf("Disconnect"));
    // A divider separates the thread list from the connection controls.
    const reconnectItem = Array.from(document.querySelectorAll('[role="menuitem"]')).find(
      (item) => item.textContent?.trim() === "Reconnect",
    );
    expect(reconnectItem?.previousElementSibling?.getAttribute("role")).toBe("separator");

    await reconnect.click();
    await expect.element(page.getByText('Reconnect "Remote box"?')).toBeVisible();
  });

  it("adds no connection controls to a local project's submenu", async () => {
    const local = {
      id: ProjectId.makeUnsafe("project-local-picker"),
      name: "Local repo",
      cwd: "/repo",
    } as Project;
    useStore.setState({ projects: [activeProject, local], threads: [] });
    await render(
      <BranchToolbarProjectMenu activeProject={activeProject} activeThreadId={undefined} />,
    );
    await page.getByRole("button", { name: "Selector project" }).click();
    await page.getByRole("menuitem", { name: "Local repo" }).hover();
    await expect.element(page.getByText("No recent threads").first()).toBeVisible();
    expect(page.getByRole("menuitem", { name: "Reconnect" }).query()).toBeNull();
  });

  it("shows each project's workspace kind icon in the picker and its trigger", async () => {
    const reachable = {
      id: ProjectId.makeUnsafe("p-up"),
      name: "Up box",
      cwd: "/a",
      workspaceExecutionTargetId: "ssh:up",
    } as Project;
    const unreachable = {
      id: ProjectId.makeUnsafe("p-down"),
      name: "Down box",
      cwd: "/b",
      workspaceExecutionTargetId: "ssh:down",
    } as Project;
    useStore.setState({ projects: [activeProject, reachable, unreachable], threads: [] });
    useRemoteAccessStore.setState({
      disconnectedTargetsLoaded: true,
      verifiedExecutionTargetIds: { "ssh:up": true },
    });
    await render(
      <AppAtomRegistryProvider>
        <BranchToolbarProjectMenu activeProject={activeProject} activeThreadId={undefined} />
      </AppAtomRegistryProvider>,
    );
    await page.getByRole("button", { name: "Selector project" }).click();
    const iconOf = (name: string) =>
      page.getByRole("menuitem", { name }).element().querySelector("[data-workspace-kind]");
    await expect.poll(() => iconOf("Up box")?.getAttribute("data-status")).toBe("ok");
    expect(iconOf("Up box")?.getAttribute("data-workspace-kind")).toBe("remote");
    expect(iconOf("Down box")?.getAttribute("data-status")).toBe("failed");
    expect(iconOf("Selector project")?.getAttribute("data-workspace-kind")).toBe("local");
  });

  it.each([
    [true, "ok"],
    [false, "failed"],
  ])("shows the server icon in a bound window (connected %s)", async (connected, status) => {
    setBackendScope({
      kind: "bound",
      profileId: "vps",
      label: "VPS",
      http: { origin: "http://127.0.0.1:41234", headers: {} },
    });
    if (connected) recordWsConnectionOpened();
    useStore.setState({ projects: [activeProject], threads: [] });
    try {
      await render(
        <AppAtomRegistryProvider>
          <BranchToolbarProjectMenu activeProject={activeProject} activeThreadId={undefined} />
        </AppAtomRegistryProvider>,
      );
      const trigger = page.getByRole("button", { name: "Selector project" });
      await expect
        .poll(() =>
          trigger.element().querySelector("[data-workspace-kind]")?.getAttribute("data-status"),
        )
        .toBe(status);
      expect(
        trigger
          .element()
          .querySelector("[data-workspace-kind]")
          ?.getAttribute("data-workspace-kind"),
      ).toBe("remote-backend");
    } finally {
      setBackendScope({ kind: "local" });
      resetWsConnectionStateForTests();
    }
  });
});

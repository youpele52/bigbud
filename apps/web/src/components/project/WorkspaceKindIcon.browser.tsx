import "../../index.css";

import { page } from "vitest/browser";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "vitest-browser-react";

import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { setBackendScope } from "../../rpc/backendScope.state";
import {
  recordWsConnectionOpened,
  resetWsConnectionStateForTests,
} from "../../rpc/wsConnectionState";
import { useRemoteAccessStore } from "../../stores/remoteAccess/remoteAccess.store";
import { SidebarInyosiraLocationLine } from "../sidebar/Sidebar.inyosiraLocation";
import { SidebarRemoteWorkspaceStatusIcon } from "../sidebar/SidebarRemoteWorkspaceStatusIcon";

const REMOTE = "ssh:me@vps.example";

function bindWindow(connected: boolean) {
  setBackendScope({
    kind: "bound",
    profileId: "vps",
    label: "VPS",
    http: { origin: "http://127.0.0.1:41234", headers: {} },
  });
  if (connected) recordWsConnectionOpened();
}

function markReachable(reachable: boolean) {
  useRemoteAccessStore.setState({
    disconnectedTargetsLoaded: true,
    verifiedExecutionTargetIds: reachable ? { [REMOTE]: true } : {},
  });
}

function Surfaces({ targetId }: { targetId: string }) {
  return (
    <AppAtomRegistryProvider>
      <div data-testid="sidebar">
        <SidebarRemoteWorkspaceStatusIcon
          executionTargetId={targetId}
          remoteTargetLabel="VPS app"
        />
      </div>
      <div data-testid="inyosira">
        <SidebarInyosiraLocationLine
          location={{ kind: targetId === "local" ? "local" : "remote", label: "App", targetId }}
        />
      </div>
    </AppAtomRegistryProvider>
  );
}

function iconIn(testId: string) {
  return page.getByTestId(testId).element().querySelector("[data-workspace-kind]")!;
}

async function expectBoth(kind: string, status: string) {
  for (const surface of ["sidebar", "inyosira"]) {
    await expect.poll(() => iconIn(surface).getAttribute("data-workspace-kind")).toBe(kind);
    expect(iconIn(surface).getAttribute("data-status")).toBe(status);
  }
}

describe("WorkspaceKindIcon in the sidebar Remote Workspaces list and Inyosira line", () => {
  afterEach(async () => {
    await cleanup();
    setBackendScope({ kind: "local" });
    resetWsConnectionStateForTests();
    useRemoteAccessStore.setState({ verifiedExecutionTargetIds: {} });
  });

  it("shows the laptop for a local project", async () => {
    await render(<Surfaces targetId="local" />);
    await expectBoth("local", "none");
    expect(iconIn("inyosira").querySelector(".lucide-laptop-minimal")).not.toBeNull();
  });

  it("shows the cloud-server icon without a dot for a reachable remote workspace", async () => {
    markReachable(true);
    await render(<Surfaces targetId={REMOTE} />);
    await expectBoth("remote", "ok");
    expect(iconIn("sidebar").querySelector(".bg-emerald-500")).toBeNull();
    await expect.element(page.getByRole("img", { name: "VPS app: Connected" })).toBeVisible();
  });

  it("shows no dot for an unreachable remote workspace", async () => {
    markReachable(false);
    await render(<Surfaces targetId={REMOTE} />);
    await expectBoth("remote", "failed");
    expect(iconIn("inyosira").querySelector(".bg-red-500")).toBeNull();
  });

  it("shows the server icon with green dots while the bound backend is connected", async () => {
    bindWindow(true);
    await render(<Surfaces targetId="local" />);
    await expectBoth("remote-backend", "ok");
    expect(iconIn("sidebar").querySelectorAll("circle.text-emerald-500")).toHaveLength(2);
  });

  it("shows the server icon with red dots while the bound backend is not connected", async () => {
    bindWindow(false);
    await render(<Surfaces targetId="local" />);
    await expectBoth("remote-backend", "failed");
    expect(iconIn("inyosira").querySelectorAll("circle.text-red-500")).toHaveLength(2);
  });
});

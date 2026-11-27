import "../../index.css";

import { ProjectId } from "@bigbud/contracts";
import { page } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";

import type { Project } from "../../models/types";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { setBackendScope } from "../../rpc/backendScope.state";
import {
  recordWsConnectionOpened,
  resetWsConnectionStateForTests,
} from "../../rpc/wsConnectionState";
import { useStore } from "../../stores/main";
import { useRemoteAccessStore } from "../../stores/remoteAccess/remoteAccess.store";

vi.mock("../../hooks/useSettings", () => ({
  useSettings: () => ({ sidebarThreadSortOrder: "updated", sidebarProjectSortOrder: "manual" }),
}));

import { CompactChatPicker } from "./CompactChatPicker";

const local = { id: ProjectId.makeUnsafe("p-local"), name: "Local repo", cwd: "/repo" } as Project;
const up = {
  id: ProjectId.makeUnsafe("p-up"),
  name: "Up box",
  cwd: "/a",
  workspaceExecutionTargetId: "ssh:up",
} as Project;
const down = {
  id: ProjectId.makeUnsafe("p-down"),
  name: "Down box",
  cwd: "/b",
  workspaceExecutionTargetId: "ssh:down",
} as Project;

const compactChat = {
  projectId: local.id,
  projectName: "Local repo",
  threadId: null,
  loadMoreProjects: vi.fn(async () => {}),
  loadProjectThreads: vi.fn(async () => {}),
  newChat: vi.fn(),
  selectThread: vi.fn(async () => {}),
} as never;

async function renderPicker() {
  await render(
    <AppAtomRegistryProvider>
      <CompactChatPicker compactChat={compactChat} />
    </AppAtomRegistryProvider>,
  );
}

function iconAttr(element: Element, attr: string) {
  return element.querySelector("[data-workspace-kind]")?.getAttribute(attr);
}

describe("CompactChatPicker workspace kind icons", () => {
  afterEach(async () => {
    await cleanup();
    document.body.innerHTML = "";
    useStore.setState({ projects: [] });
    setBackendScope({ kind: "local" });
    resetWsConnectionStateForTests();
  });

  it("shows laptop, reachable and unreachable remote icons in the project list", async () => {
    useStore.setState({ projects: [local, up, down] });
    useRemoteAccessStore.setState({
      disconnectedTargetsLoaded: true,
      verifiedExecutionTargetIds: { "ssh:up": true },
    });
    await renderPicker();
    const trigger = page.getByRole("button", { name: "Choose floating chat" });
    expect(iconAttr(trigger.element(), "data-workspace-kind")).toBe("local");
    await trigger.click();
    const item = (name: string) => page.getByRole("menuitem", { name }).element();
    await expect.poll(() => iconAttr(item("Up box"), "data-status")).toBe("ok");
    expect(iconAttr(item("Up box"), "data-workspace-kind")).toBe("remote");
    expect(iconAttr(item("Down box"), "data-status")).toBe("failed");
    expect(iconAttr(item("Local repo"), "data-workspace-kind")).toBe("local");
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
    useStore.setState({ projects: [local] });
    await renderPicker();
    const trigger = page.getByRole("button", { name: "Choose floating chat" }).element();
    await expect.poll(() => iconAttr(trigger, "data-status")).toBe(status);
    expect(iconAttr(trigger, "data-workspace-kind")).toBe("remote-backend");
  });
});

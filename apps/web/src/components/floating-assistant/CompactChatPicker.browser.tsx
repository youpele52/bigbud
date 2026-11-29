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

const mocks = vi.hoisted(() => ({ loadMore: vi.fn(), api: {} }));
vi.mock("../../rpc/nativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../rpc/nativeApi")>()),
  readNativeApi: () => mocks.api,
}));
vi.mock("../../routes/-__root.bounded-bootstrap", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../routes/-__root.bounded-bootstrap")>()),
  loadMoreProjectCatalog: mocks.loadMore,
}));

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

const refreshPickerCatalog = vi.fn(async () => {});
const compactChat = {
  projectId: local.id,
  projectName: "Local repo",
  threadId: null,
  refreshPickerCatalog,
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
    useStore.setState({
      projects: [],
      projectCatalogRetryHeadByScope: { local: false, remote: false },
      projectCatalogCursorByScope: { local: null, remote: null },
    });
    mocks.loadMore.mockReset();
    refreshPickerCatalog.mockClear();
    setBackendScope({ kind: "local" });
    resetWsConnectionStateForTests();
  });

  it.each(["local", "remote"] as const)(
    "loads %s explicitly and reveals the new project beyond the preview",
    async (scope) => {
      const projects = Array.from({ length: 6 }, (_, index) => ({
        ...local,
        id: ProjectId.makeUnsafe(`base-${index}`),
        name: `Base ${index}`,
      }));
      useStore.setState({
        projects,
        projectCatalogRetryHeadByScope: { local: true, remote: true },
        projectCatalogRemainingCountByScope: { local: 1, remote: 1 },
      });
      mocks.loadMore.mockImplementation(async ({ scope: selectedScope }) => {
        useStore.setState({
          projects: [
            ...projects,
            {
              ...local,
              id: ProjectId.makeUnsafe(`new-${selectedScope}`),
              name: `New ${selectedScope}`,
            },
          ],
        });
      });
      await renderPicker();
      const trigger = page.getByRole("button", { name: "Choose floating chat" });
      await trigger.click();
      expect(refreshPickerCatalog).toHaveBeenCalledTimes(1);
      expect(mocks.loadMore).not.toHaveBeenCalled();
      await trigger.click();
      expect(refreshPickerCatalog).toHaveBeenCalledTimes(1);
      expect(mocks.loadMore).not.toHaveBeenCalled();
      await trigger.click();
      expect(refreshPickerCatalog).toHaveBeenCalledTimes(2);
      await page
        .getByRole("menuitem", {
          name: scope === "local" ? "Load 1 more project" : "Load 1 more workspace",
        })
        .click();
      expect(mocks.loadMore).toHaveBeenCalledExactlyOnceWith({ api: mocks.api, scope });
      await expect.element(page.getByRole("menuitem", { name: `New ${scope}` })).toBeVisible();
    },
  );

  it("exposes already loaded projects beyond the six-item preview", async () => {
    const projects = Array.from({ length: 8 }, (_, index) => ({
      ...local,
      id: ProjectId.makeUnsafe(`preview-${index}`),
      name: `Preview ${index}`,
    }));
    useStore.setState({ projects });
    await renderPicker();
    const trigger = page.getByRole("button", { name: "Choose floating chat" });
    await trigger.click();
    await page.getByRole("menuitem", { name: "Show all loaded projects" }).click();
    await trigger.click();
    await expect.element(page.getByRole("menuitem", { name: "Preview 7" })).toBeVisible();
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

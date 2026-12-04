import { ProjectId } from "@bigbud/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createSpyStorage,
  IDENTITY_A,
  installWindow,
  PREFIX_A,
  type SpyStorage,
} from "../../lib/backendScopedStorage.test.helpers";

const UI_KEY = "bigbud:ui-state:v1";
const localProject = ProjectId.makeUnsafe("project-a");
const collapsedProject = ProjectId.makeUnsafe("project-b");
const newProject = ProjectId.makeUnsafe("project-new");
const PROJECTS = [
  { id: localProject, cwd: "/work/a" },
  { id: collapsedProject, cwd: "/work/b" },
  { id: newProject, cwd: "/work/new" },
];

const EXPANDED_SIDEBAR_SECTIONS = {
  chatsExpanded: true,
  favouritesExpanded: true,
  projectsExpanded: true,
  remoteWorkspacesExpanded: true,
};
const EXPANDED_SIDEBAR = {
  ...EXPANDED_SIDEBAR_SECTIONS,
  collapsedProjectCwds: ["/work/b"],
  expandedProjectCwds: ["/work/a"],
  lastActiveThreadId: "thread-recent",
  projectOrderCwds: ["/work/b", "/work/a"],
};
const ALL_COLLAPSED = {
  chatsExpanded: false,
  favouritesExpanded: false,
  projectsExpanded: false,
  remoteWorkspacesExpanded: false,
};

/** Mimics one renderer window of the desktop app process `launchId`: modules load (stores read
 * storage), then a bound window's bootstrap learns its backend identity. */
async function openWindow(
  storage: SpyStorage,
  options: { launchId: string; role?: string; search?: string },
) {
  vi.resetModules();
  installWindow(storage, options.search ?? "");
  Object.assign(window, {
    desktopBridge: {
      getLaunchId: () => options.launchId,
      getWindowRole: () => options.role ?? "main",
    },
  });
  const calm = await import("../../lib/calmStartup");
  calm.__detectCalmLaunchIdForTests();
  const scoped = await import("../../lib/backendScopedStorage");
  const ui = await import("./ui.store");
  return { scoped, ui, store: ui.useUiStateStore };
}

type OpenWindow = Awaited<ReturnType<typeof openWindow>>;

function sidebarSections({ store }: OpenWindow) {
  const { chatsExpanded, favouritesExpanded, projectsExpanded, remoteWorkspacesExpanded } =
    store.getState();
  return { chatsExpanded, favouritesExpanded, projectsExpanded, remoteWorkspacesExpanded };
}

afterEach(() => vi.unstubAllGlobals());

describe("calm startup for the Projects sidebar", () => {
  it("collapses every section and project on a new launch and keeps the recent chat", async () => {
    const storage = createSpyStorage({ [UI_KEY]: JSON.stringify(EXPANDED_SIDEBAR) });
    const window = await openWindow(storage, { launchId: "launch-1" });

    expect(sidebarSections(window)).toEqual(ALL_COLLAPSED);
    expect(window.store.getState().lastActiveThreadId).toBe("thread-recent");
    window.store.getState().syncProjects(PROJECTS);
    expect(window.store.getState().projectExpandedById).toEqual({
      [localProject]: false,
      [collapsedProject]: false,
      [newProject]: false,
    });
    expect(window.store.getState().projectOrder).toEqual([
      collapsedProject,
      localProject,
      newProject,
    ]);
    expect(JSON.parse(storage.entries.get(UI_KEY)!)).toMatchObject({
      ...ALL_COLLAPSED,
      collapsedProjectCwds: ["/work/b", "/work/a"],
      expandedProjectCwds: [],
      lastActiveThreadId: "thread-recent",
    });
  });

  it("lets projects added later in the launch default to expanded", async () => {
    const storage = createSpyStorage({ [UI_KEY]: JSON.stringify(EXPANDED_SIDEBAR) });
    const { store } = await openWindow(storage, { launchId: "launch-1" });
    store.getState().syncProjects(PROJECTS.slice(0, 2));
    store.getState().syncProjects(PROJECTS);
    expect(store.getState().projectExpandedById).toEqual({
      [localProject]: false,
      [collapsedProject]: false,
      [newProject]: true,
    });
  });

  it("keeps the user's in-launch changes when the same state is read again", async () => {
    const storage = createSpyStorage({ [UI_KEY]: JSON.stringify(EXPANDED_SIDEBAR) });
    const { store, ui } = await openWindow(storage, { launchId: "launch-1" });
    store.getState().syncProjects(PROJECTS);
    store.getState().setProjectsExpanded(true);
    store.getState().setProjectExpanded(collapsedProject, true);
    ui.persistState(store.getState());

    const reread = ui.readPersistedState();
    expect(reread).toMatchObject({ projectsExpanded: true, chatsExpanded: false });
    store.setState(reread);
    store.getState().syncProjects(PROJECTS);
    expect(store.getState().projectExpandedById).toMatchObject({
      [localProject]: false,
      [collapsedProject]: true,
    });
  });

  it("does not calm again on a reload or dock reopen, but does on the next launch", async () => {
    const storage = createSpyStorage({ [UI_KEY]: JSON.stringify(EXPANDED_SIDEBAR) });
    const first = await openWindow(storage, { launchId: "launch-1" });
    first.store.getState().setChatsExpanded(true);
    first.ui.persistState(first.store.getState());

    const reloaded = await openWindow(storage, { launchId: "launch-1" });
    expect(sidebarSections(reloaded)).toEqual({ ...ALL_COLLAPSED, chatsExpanded: true });

    const restarted = await openWindow(storage, { launchId: "launch-2" });
    expect(sidebarSections(restarted)).toEqual(ALL_COLLAPSED);
  });

  it.each(["mascot", "compact-chat"])("never calms or writes from a %s window", async (role) => {
    const storage = createSpyStorage({ [UI_KEY]: JSON.stringify(EXPANDED_SIDEBAR) });
    const window = await openWindow(storage, { launchId: "launch-1", role });
    expect(sidebarSections(window)).toEqual(EXPANDED_SIDEBAR_SECTIONS);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("never calms a backend-bound window", async () => {
    const storage = createSpyStorage({
      [`${PREFIX_A}${UI_KEY}`]: JSON.stringify(EXPANDED_SIDEBAR),
    });
    const window = await openWindow(storage, {
      launchId: "launch-1",
      role: "remote-backend",
      search: "?backend=prof-a",
    });
    window.scoped.setBackendStorageIdentity(IDENTITY_A);
    expect(sidebarSections(window)).toEqual(EXPANDED_SIDEBAR_SECTIONS);
    // The re-read's normal last-active-thread flush may write; calm state and markers never do.
    expect(JSON.parse(storage.entries.get(`${PREFIX_A}${UI_KEY}`)!)).toMatchObject(
      EXPANDED_SIDEBAR_SECTIONS,
    );
    expect([...storage.entries.keys()].some((key) => key.includes("calm-startup"))).toBe(false);
  });

  it("writes the calm state back when only a legacy key exists", async () => {
    const storage = createSpyStorage({
      "t3code:ui-state:v1": JSON.stringify({
        expandedProjectCwds: ["/work/a"],
        projectOrderCwds: ["/work/a"],
      }),
    });
    const first = await openWindow(storage, { launchId: "launch-1" });
    expect(sidebarSections(first)).toEqual(ALL_COLLAPSED);
    expect(JSON.parse(storage.entries.get(UI_KEY)!)).toEqual({
      ...ALL_COLLAPSED,
      collapsedProjectCwds: ["/work/a"],
      expandedProjectCwds: [],
      projectOrderCwds: ["/work/a"],
    });

    const reloaded = await openWindow(storage, { launchId: "launch-1" });
    expect(sidebarSections(reloaded)).toEqual(ALL_COLLAPSED);
    reloaded.store.getState().syncProjects(PROJECTS.slice(0, 1));
    expect(reloaded.store.getState().projectExpandedById).toEqual({ [localProject]: false });
  });

  it("collapses the sections on a new launch without saved state", async () => {
    const window = await openWindow(createSpyStorage(), { launchId: "launch-1" });
    expect(sidebarSections(window)).toEqual(ALL_COLLAPSED);
    window.store.getState().syncProjects(PROJECTS);
    expect(Object.values(window.store.getState().projectExpandedById)).toEqual([
      false,
      false,
      false,
    ]);
  });
});

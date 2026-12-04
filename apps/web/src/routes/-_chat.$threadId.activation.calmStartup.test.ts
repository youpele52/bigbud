import {
  BUILT_IN_CHATS_PROJECT_ID,
  ProjectId,
  ThreadId,
  type ExecutionTargetId,
} from "@bigbud/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createSpyStorage, installWindow } from "../lib/backendScopedStorage.test.helpers";
import type { Project, Thread } from "../models/types";

const UI_KEY = "bigbud:ui-state:v1";
const RECENT = ThreadId.makeUnsafe("thread-recent");
const localProject = ProjectId.makeUnsafe("project-local");
const remoteWorkspace = ProjectId.makeUnsafe("project-remote");
const otherProject = ProjectId.makeUnsafe("project-other");

function makeThread(projectId: ProjectId, overrides: Partial<Thread> = {}): Thread {
  return {
    id: RECENT,
    projectId,
    purpose: "standard",
    archivedAt: null,
    deletingAt: null,
    pinnedAt: null,
    ...overrides,
  } as Thread;
}

function makeProject(id: ProjectId, workspaceExecutionTargetId: ExecutionTargetId): Project {
  return { id, workspaceExecutionTargetId, deletingAt: null } as Project;
}

/** A fresh launch whose previous session left everything expanded. */
async function openCalmLaunch() {
  vi.resetModules();
  installWindow(
    createSpyStorage({
      [UI_KEY]: JSON.stringify({
        chatsExpanded: true,
        expandedProjectCwds: ["/local", "/remote", "/other"],
        favouritesExpanded: true,
        lastActiveThreadId: RECENT,
        projectsExpanded: true,
        remoteWorkspacesExpanded: true,
      }),
    }),
  );
  const calm = await import("../lib/calmStartup");
  calm.__setCalmLaunchIdForTests("launch-1");
  const ui = await import("../stores/ui/ui.store");
  const activation = await import("./-_chat.$threadId.activation");
  ui.useUiStateStore.getState().syncProjects([
    { id: localProject, cwd: "/local" },
    { id: remoteWorkspace, cwd: "/remote" },
    { id: otherProject, cwd: "/other" },
  ]);
  const reveal = (input: { thread: Thread | undefined; project?: Project; isPinned?: boolean }) => {
    const current = activation.resolveCanonicalThreadRouteActivation({
      thread: input.thread,
      project: input.project,
      isPinned: input.isPinned ?? false,
    });
    const transition = activation.resolveCanonicalThreadRevealTransition(
      { contextKey: null, pinned: false, threadId: null },
      current,
    );
    if (current) activation.revealCanonicalThreadRoute(current, transition);
  };
  const sidebar = () => {
    const state = ui.useUiStateStore.getState();
    return {
      favourites: state.favouritesExpanded,
      chats: state.chatsExpanded,
      projects: state.projectsExpanded,
      remote: state.remoteWorkspacesExpanded,
      expandedProjects: Object.entries(state.projectExpandedById)
        .filter(([, expanded]) => expanded)
        .map(([projectId]) => projectId),
    };
  };
  return { reveal, sidebar };
}

const NOTHING_OPEN = {
  favourites: false,
  chats: false,
  projects: false,
  remote: false,
  expandedProjects: [],
};

afterEach(() => vi.unstubAllGlobals());

describe("calm startup reveal of the most recent chat", () => {
  it("opens only Chats for a built-in chat", async () => {
    const { reveal, sidebar } = await openCalmLaunch();
    reveal({ thread: makeThread(BUILT_IN_CHATS_PROJECT_ID) });
    expect(sidebar()).toEqual({ ...NOTHING_OPEN, chats: true });
  });

  it("opens only Projects and the chat's local project", async () => {
    const { reveal, sidebar } = await openCalmLaunch();
    reveal({ thread: makeThread(localProject), project: makeProject(localProject, "local") });
    expect(sidebar()).toEqual({
      ...NOTHING_OPEN,
      projects: true,
      expandedProjects: [localProject],
    });
  });

  it("opens only Remote Workspaces and the chat's workspace", async () => {
    const { reveal, sidebar } = await openCalmLaunch();
    reveal({
      thread: makeThread(remoteWorkspace),
      project: makeProject(remoteWorkspace, "ssh:workspace" as ExecutionTargetId),
    });
    expect(sidebar()).toEqual({
      ...NOTHING_OPEN,
      remote: true,
      expandedProjects: [remoteWorkspace],
    });
  });

  it("opens only Pinned for a pinned chat, then reveals other chats normally", async () => {
    const { reveal, sidebar } = await openCalmLaunch();
    const project = makeProject(localProject, "local");
    reveal({ thread: makeThread(localProject), project, isPinned: true });
    expect(sidebar()).toEqual({ ...NOTHING_OPEN, favourites: true });

    // The project becoming resolved later re-runs the reveal for the same chat.
    reveal({ thread: makeThread(localProject), project, isPinned: true });
    expect(sidebar()).toEqual({ ...NOTHING_OPEN, favourites: true });

    const other = ThreadId.makeUnsafe("thread-other");
    reveal({
      thread: makeThread(otherProject, { id: other }),
      project: makeProject(otherProject, "local"),
      isPinned: true,
    });
    expect(sidebar()).toEqual({
      ...NOTHING_OPEN,
      favourites: true,
      projects: true,
      expandedProjects: [otherProject],
    });
  });

  it("knows the pin from the thread before the sidebar pin list loads", async () => {
    const { reveal, sidebar } = await openCalmLaunch();
    const pinnedThread = makeThread(localProject, { pinnedAt: "2026-01-01T00:00:00.000Z" });
    // First activation: project not resolved yet, sidebar pin list not loaded.
    reveal({ thread: pinnedThread, isPinned: false });
    // Later: the project resolves and the sidebar pin list arrives.
    reveal({ thread: pinnedThread, project: makeProject(localProject, "local"), isPinned: true });
    expect(sidebar()).toEqual({ ...NOTHING_OPEN, favourites: true });
  });

  it("keeps everything collapsed when the recent chat cannot be resolved", async () => {
    const { reveal, sidebar } = await openCalmLaunch();
    reveal({ thread: undefined });
    reveal({ thread: makeThread(localProject, { archivedAt: "2026-01-01T00:00:00.000Z" }) });
    expect(sidebar()).toEqual(NOTHING_OPEN);
  });
});

import { useSyncExternalStore } from "react";

import type { Project } from "../../models/types";

type AddProjectHandlers = {
  handleStartAddProject: () => void;
  isFlowVisible: () => boolean;
  /** Focus the project using this folder, or start Add project with it filled in. */
  openWorkspacePath: (workspacePath: string) => void;
};

let handlers: AddProjectHandlers | null = null;
/** A folder requested before the sidebar registered (a remote backend window still loading). */
let pendingWorkspacePath: string | null = null;
const listeners = new Set<() => void>();

function notifyListeners() {
  listeners.forEach((listener) => {
    listener();
  });
}

export function registerSidebarAddProjectHandlers(nextHandlers: AddProjectHandlers) {
  handlers = nextHandlers;
  if (pendingWorkspacePath !== null) {
    const workspacePath = pendingWorkspacePath;
    pendingWorkspacePath = null;
    nextHandlers.openWorkspacePath(workspacePath);
  }
  notifyListeners();
  return () => {
    if (handlers === nextHandlers) {
      handlers = null;
      notifyListeners();
    }
  };
}

export function startSidebarAddProjectFlow() {
  handlers?.handleStartAddProject();
}

/** Delivers a requested folder now, or once the sidebar registers. The latest request wins. */
export function requestSidebarWorkspacePath(workspacePath: string) {
  if (handlers) handlers.openWorkspacePath(workspacePath);
  else pendingWorkspacePath = workspacePath;
}

const normalizeFolder = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);

/** The local project already using this folder (trailing slashes ignored), if any. */
export function findLocalProjectForWorkspace(
  projects: ReadonlyArray<Project>,
  workspacePath: string,
): Project | undefined {
  const wanted = normalizeFolder(workspacePath);
  return projects.find(
    (project) =>
      project.cwd !== null &&
      normalizeFolder(project.cwd) === wanted &&
      (project.workspaceExecutionTargetId ?? project.executionTargetId ?? "local") === "local",
  );
}

export function isSidebarAddProjectFlowVisible() {
  return handlers?.isFlowVisible() ?? false;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSidebarAddProjectFlowVisible() {
  return useSyncExternalStore(subscribe, isSidebarAddProjectFlowVisible, () => false);
}

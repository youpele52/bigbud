import type { Project } from "../../models/types";

/**
 * Lets surfaces outside the sidebar (a thread's workspace notice) open the sidebar's
 * remote workspace edit dialog, for example to choose a new folder. A request made before
 * the sidebar registers is delivered when it does; the latest request wins.
 */
type OpenEdit = (project: Project) => void;

let handler: OpenEdit | null = null;
let pending: Project | null = null;

export function registerRemoteWorkspaceEditHandler(next: OpenEdit): () => void {
  handler = next;
  if (pending) {
    const project = pending;
    pending = null;
    next(project);
  }
  return () => {
    if (handler === next) handler = null;
  };
}

export function requestRemoteWorkspaceEdit(project: Project): void {
  if (handler) handler(project);
  else pending = project;
}

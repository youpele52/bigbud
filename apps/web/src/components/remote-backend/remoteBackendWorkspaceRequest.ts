import { useEffect } from "react";

import { requestSidebarWorkspacePath } from "../sidebar/SidebarAddProjectBridge";

/** Query parameter the desktop shell sets on a new bound window (`remoteBackendWindow.ts`). */
export const REMOTE_BACKEND_WORKSPACE_QUERY_PARAM = "workspace";

/** Same bounds as the desktop shell: an absolute folder without control characters. */
export function parseRequestedWorkspacePath(value: string | null): string | null {
  if (value === null || !value.startsWith("/") || value.length > 4096) return null;
  // oxlint-disable-next-line no-control-regex -- rejecting control characters is the point.
  return /[\u0000-\u001f\u007f-\u009f]/.test(value) ? null : value;
}

export function readRequestedWorkspacePath(
  search: string = typeof window === "undefined" ? "" : (window.location?.search ?? ""),
): string | null {
  return parseRequestedWorkspacePath(
    new URLSearchParams(search).get(REMOTE_BACKEND_WORKSPACE_QUERY_PARAM),
  );
}

/**
 * Bound windows only: open the folder this window was opened on, and any folder asked for later
 * (the shell focuses the existing window and forwards the path). The sidebar focuses the project
 * using it, or starts Add project with it filled in.
 */
export function useRemoteBackendWorkspaceRequests(): void {
  useEffect(() => {
    const initial = readRequestedWorkspacePath();
    if (initial) requestSidebarWorkspacePath(initial);
    return window.desktopBridge?.onRemoteBackendWorkspaceRequest?.((workspacePath) => {
      const parsed = parseRequestedWorkspacePath(workspacePath);
      if (parsed) requestSidebarWorkspacePath(parsed);
    });
  }, []);
}

export function RemoteBackendWorkspaceRequests(): null {
  useRemoteBackendWorkspaceRequests();
  return null;
}

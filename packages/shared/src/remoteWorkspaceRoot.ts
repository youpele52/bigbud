/**
 * The SSH owner admits a remote workspace root only when it is an absolute, normalized
 * project folder below the remote root: never `/` itself, and no empty, `.` or `..`
 * segments (`transport/workspace.rs` `configured_root`). Every request for a workspace at a
 * refused root fails, so the app refuses such a root when the workspace is created or moved.
 * A `~`-relative path is resolved on the host later and is not judged here.
 */
export const SSH_WORKSPACE_ROOT_REFUSAL =
  "bigbud can't use the remote root folder (/) as a workspace. Choose a project folder, such as ~/projects/app.";
export const SSH_WORKSPACE_ROOT_NOT_NORMAL =
  "Use a plain absolute folder path, without '.', '..' or empty segments.";

/** Trims whitespace and trailing slashes (`/srv/app/` → `/srv/app`); `/` stays `/`. */
export function normalizeSshWorkspaceRoot(root: string): string {
  const path = root.trim();
  const trimmed = path.replace(/\/+$/u, "");
  return trimmed === "" && path.startsWith("/") ? "/" : trimmed;
}

/**
 * Why the owner would refuse `root`, or null. The value is judged as stored: a trailing
 * slash is an empty segment the owner refuses, so callers normalize first
 * (`normalizeSshWorkspaceRoot`) and the server refuses anything still not normalized.
 */
export function sshWorkspaceRootRefusal(root: string): string | null {
  const path = root.trim();
  if (!path.startsWith("/")) return null;
  if (/^\/+$/u.test(path)) return SSH_WORKSPACE_ROOT_REFUSAL;
  const segments = path.slice(1).split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === ".."))
    return SSH_WORKSPACE_ROOT_NOT_NORMAL;
  return null;
}

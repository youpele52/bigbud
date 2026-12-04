/**
 * The SSH owner admits a remote workspace root only when it is an absolute, normalized path:
 * the remote root `/` itself, or a folder with no empty, `.` or `..` segments
 * (`transport/workspace.rs` `configured_root`). Every request for a workspace at a refused root
 * fails, so the app refuses such a root when the workspace is created or moved. Whether the
 * host lets the SSH user read the folder is left to the host, whose own error is surfaced.
 * A `~`-relative path is resolved on the host later and is not judged here.
 */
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
 * slash (or `//`) is an empty segment the owner refuses, so callers normalize first
 * (`normalizeSshWorkspaceRoot`) and the server refuses anything still not normalized.
 */
export function sshWorkspaceRootRefusal(root: string): string | null {
  const path = root.trim();
  if (!path.startsWith("/") || path === "/") return null;
  const segments = path.slice(1).split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === ".."))
    return SSH_WORKSPACE_ROOT_NOT_NORMAL;
  return null;
}

/**
 * `path` relative to the remote workspace `root` (`""` for the root itself), or null when it
 * lies outside. Containment is by whole segments; with the root `/`, every absolute path is
 * inside. Both values are compared as given, so callers pass normalized paths.
 */
export function relativeToRemoteWorkspaceRoot(root: string, path: string): string | null {
  if (path === root) return "";
  const prefix = root === "/" ? "/" : `${root}/`;
  if (!path.startsWith(prefix)) return null;
  const relative = path.slice(prefix.length);
  return relative === "" ? null : relative;
}

/** Whether `path` is the remote workspace `root` or lies beneath it (`/` contains every path). */
export function isWithinRemoteWorkspaceRoot(root: string, path: string): boolean {
  return relativeToRemoteWorkspaceRoot(root, path) !== null;
}

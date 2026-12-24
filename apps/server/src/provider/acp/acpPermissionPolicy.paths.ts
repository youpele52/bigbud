/**
 * Which files an ACP tool call changes, and whether they all stay inside the thread's folders.
 *
 * Containment is synchronous on purpose: symlinks are resolved with `realpathSync.native` before
 * comparing, so a lexical `..` or a link out of the workspace cannot hide where a write lands.
 *
 * @module acpPermissionPolicy.paths
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/**
 * Every path a change touches, as the agent sent it, or "unknown" when any part of the change
 * could not be read. An unknown change is never approved by a folder check.
 */
export type AcpChangedPaths = ReadonlyArray<string> | "unknown";

/** The thread's working directory and any other folders it may write to. */
export interface AcpWorkspaceRoots {
  readonly cwd: string | null;
  readonly extraRoots?: ReadonlyArray<string>;
}

/** A change naming more paths than this is treated as unknown rather than checked one by one. */
const MAX_ACP_CHANGED_PATHS = 256;

/** The keys of a tool call's raw input that name a file it changes. */
export const ACP_RAW_INPUT_PATH_KEYS = ["path", "filePath", "file_path"] as const;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * The path when policy can resolve it the way the agent will. Relative paths starting with `~`,
 * carrying a URL scheme or drive prefix, or using backslashes on POSIX may name another file.
 */
function checkablePath(value: unknown): string | undefined {
  if (typeof value !== "string" || value.trim().length === 0 || value.includes("\0")) {
    return undefined;
  }
  if (NodePath.isAbsolute(value)) return value;
  if (value.startsWith("~") || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) return undefined;
  if (NodePath.sep === "/" && value.includes("\\")) return undefined;
  return value;
}

function collectDiffPaths(
  entry: Record<string, unknown>,
  requirePath: (value: unknown) => void,
): boolean {
  if (entry.changes === undefined || entry.changes === null) {
    requirePath(entry.path);
    return true;
  }
  if (!Array.isArray(entry.changes)) return false;
  if (entry.path !== undefined && entry.path !== null) requirePath(entry.path);
  let complete = true;
  for (const value of entry.changes) {
    const change = asRecord(value);
    switch (change?.operation) {
      case "move":
        requirePath(change.oldPath);
        requirePath(change.path);
        break;
      case "add":
      case "delete":
      case "modify":
      case "copy": // A copy only reads its source.
        requirePath(change.path);
        break;
      default:
        // An unknown operation may write where its fields do not show.
        complete = false;
    }
  }
  return complete;
}

/** Agent-specific extraction on top of the shared defaults. */
export interface AcpChangedPathOptions {
  /** Raw-input keys an agent uses for changed files, read in addition to the defaults. */
  readonly extraRawInputPathKeys?: ReadonlyArray<string>;
}

/** The files a tool call changes, from its locations, diff content and raw-input path keys. */
export function acpChangedPathsOfToolCall(
  toolCall: {
    readonly locations?: unknown;
    readonly content?: unknown;
    readonly rawInput?: unknown;
  },
  options?: AcpChangedPathOptions,
): AcpChangedPaths {
  const paths = new Set<string>();
  let complete = true;
  const requirePath = (value: unknown) => {
    const path = checkablePath(value);
    if (path === undefined) complete = false;
    else paths.add(path);
  };
  const { locations, content, rawInput } = toolCall;
  if (Array.isArray(locations)) {
    for (const location of locations) requirePath(asRecord(location)?.path);
  } else if (locations !== undefined && locations !== null) {
    complete = false;
  }
  if (Array.isArray(content)) {
    for (const value of content) {
      const entry = asRecord(value);
      if (entry?.type === "content" || entry?.type === "terminal") continue;
      if (entry?.type !== "diff" || !collectDiffPaths(entry, requirePath)) complete = false;
    }
  } else if (content !== undefined && content !== null) {
    complete = false;
  }
  const input = asRecord(rawInput);
  if (input !== undefined) {
    for (const key of [...ACP_RAW_INPUT_PATH_KEYS, ...(options?.extraRawInputPathKeys ?? [])]) {
      const value = input[key];
      if (value !== undefined && value !== null) requirePath(value);
    }
  }
  return complete && paths.size <= MAX_ACP_CHANGED_PATHS ? [...paths] : "unknown";
}

function resolveAgainst(path: string, cwd: string | null): string | undefined {
  if (path.trim().length === 0) return undefined;
  if (NodePath.isAbsolute(path)) return path;
  if (cwd === null || cwd.trim().length === 0) return undefined;
  return `${cwd}${cwd.endsWith(NodePath.sep) ? "" : NodePath.sep}${path}`;
}

function isWithinRoot(path: string, root: string): boolean {
  const relative = NodePath.relative(root, path);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${NodePath.sep}`) &&
      !NodePath.isAbsolute(relative))
  );
}

function isMissing(cause: unknown): boolean {
  return (cause as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

/** Canonical path via the nearest existing ancestor, so new files are checked too; fails closed. */
function canonicalPath(path: string): string | undefined {
  let candidate = path;
  const missingSuffix: Array<string> = [];
  while (true) {
    try {
      return NodePath.resolve(NodeFS.realpathSync.native(candidate), ...missingSuffix);
    } catch (cause) {
      if (!isMissing(cause)) return undefined;
    }
    try {
      // A dangling symlink exists but cannot be resolved: refuse it.
      NodeFS.lstatSync(candidate);
      return undefined;
    } catch (cause) {
      if (!isMissing(cause)) return undefined;
    }
    const parent = NodePath.dirname(candidate);
    if (parent === candidate) return undefined;
    missingSuffix.unshift(NodePath.basename(candidate));
    candidate = parent;
  }
}

/** True when the change names at least one path and every path is inside a workspace root. */
export function acpChangedPathsStayInWorkspace(
  changedPaths: AcpChangedPaths,
  workspace: AcpWorkspaceRoots,
): boolean {
  if (changedPaths === "unknown" || changedPaths.length === 0) return false;
  const cwd =
    typeof workspace.cwd === "string" && workspace.cwd.trim().length > 0
      ? (resolveAgainst(workspace.cwd, process.cwd()) ?? null)
      : null;
  const roots: Array<string> = [];
  for (const root of [...(cwd === null ? [] : [cwd]), ...(workspace.extraRoots ?? [])]) {
    const resolved = resolveAgainst(root, cwd);
    const canonical = resolved === undefined ? undefined : canonicalPath(resolved);
    if (canonical !== undefined) roots.push(canonical);
  }
  if (roots.length === 0) return false;

  return changedPaths.every((changedPath) => {
    const resolved = resolveAgainst(changedPath, cwd);
    const canonical = resolved === undefined ? undefined : canonicalPath(resolved);
    return canonical !== undefined && roots.some((root) => isWithinRoot(canonical, root));
  });
}

import { FILES_PANEL_DRAG_MIME } from "@bigbud/contracts/constants/filesPanelDrag.constant.ts";
import type { MacFilePromiseWebDragData } from "./macFilePromise";

const MAX_PATH_BYTES = 4096;
/** The addon's cap on the entry, in UTF-8 bytes (`kMaxValueBytes` in `macosFilePromise.inApp.mm`). */
const MAX_VALUE_BYTES = 16 * 1024;

/** An absolute POSIX path with no control characters, short enough for any remote host. */
function isRemoteAbsolutePath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith("/") &&
    Buffer.byteLength(value) <= MAX_PATH_BYTES &&
    !/\p{Cc}/u.test(value)
  );
}

/** No empty, `.` or `..` segment, so the path names one place without being resolved. */
function hasPlainSegments(path: string): boolean {
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/**
 * Builds what bigbud's own drop targets read from a native Finder drag: the same Files panel
 * entry an HTML drag of that remote item carries. The entry is rebuilt here from checked fields:
 * its name, kind and host are the promised item's, and its path must end in that name and lie
 * inside the workspace root it names. Main cannot tell which remote file the renderer meant, so
 * this bounds the shape of the entry; it does not prove the path is the promised item's.
 *
 * Returns `undefined` when the renderer sent no in-app data or the entry would not fit in the
 * native drag (the drag then serves Finder only), and `null` when it sent data that does not
 * describe the dragged item, which refuses the drag.
 */
export function finderPromiseInAppDragData(input: {
  readonly target: string;
  readonly name: string;
  readonly kind: "file" | "directory";
  readonly inApp: unknown;
}): MacFilePromiseWebDragData | null | undefined {
  if (input.inApp === undefined) return undefined;
  if (typeof input.inApp !== "object" || input.inApp === null) return null;
  const { path, workspaceRoot } = input.inApp as { path?: unknown; workspaceRoot?: unknown };
  if (
    !isRemoteAbsolutePath(path) ||
    !isRemoteAbsolutePath(workspaceRoot) ||
    !path.endsWith(`/${input.name}`)
  )
    return null;
  // The root `/` trims to "", which every absolute path is inside.
  const root = workspaceRoot.replace(/\/+$/u, "");
  if (
    !path.startsWith(`${root}/`) ||
    !hasPlainSegments(path.slice(1)) ||
    (root !== "" && !hasPlainSegments(root.slice(1)))
  )
    return null;
  const value = JSON.stringify({
    name: input.name,
    path,
    entryKind: input.kind,
    executionTargetId: input.target,
    workspaceRoot,
  });
  if (Buffer.byteLength(value) > MAX_VALUE_BYTES) return undefined;
  return { mimeType: FILES_PANEL_DRAG_MIME, value };
}

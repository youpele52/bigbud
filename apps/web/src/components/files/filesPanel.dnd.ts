import { FILES_PANEL_DRAG_MIME } from "@bigbud/contracts/constants/filesPanelDrag.constant.ts";
import { WorkspaceItemReference } from "@bigbud/contracts/orchestration/orchestration.attachments.ts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { isAbsolutePath } from "@bigbud/shared/path";

export const BIGBUD_FILES_PANEL_DRAG_MIME = FILES_PANEL_DRAG_MIME;

export interface FilesPanelDragEntry {
  name: string;
  path: string;
  entryKind: "file" | "directory";
  /** Remote identity is additive; absent values keep legacy same-host drags unchanged. */
  executionTargetId?: string;
  workspaceRoot?: string;
  /** Note or kanban card identity; absent for ordinary Files-panel entries. */
  workspaceItem?: WorkspaceItemReference;
}

const decodeWorkspaceItem = Schema.decodeUnknownOption(WorkspaceItemReference);

/** Decodes with the server contract; invalid identity is dropped, keeping the path drop. */
function parseWorkspaceItem(value: unknown): WorkspaceItemReference | undefined {
  return Option.getOrUndefined(decodeWorkspaceItem(value));
}

export function serializeFilesPanelDragEntry(entry: FilesPanelDragEntry): string {
  return JSON.stringify(entry);
}

export function writeFilesPanelDragEntry(
  dataTransfer: DataTransfer,
  entry: FilesPanelDragEntry,
): boolean {
  if (!isAbsolutePath(entry.path) || entry.path.includes("\0")) return false;
  dataTransfer.effectAllowed = "copy";
  dataTransfer.setData(BIGBUD_FILES_PANEL_DRAG_MIME, serializeFilesPanelDragEntry(entry));
  // Finder turns a remote path exposed as plain text into a .textClipping, not a file.
  if (!entry.executionTargetId) dataTransfer.setData("text/plain", entry.path);
  return true;
}

export function parseFilesPanelDragEntry(value: string): FilesPanelDragEntry | null {
  try {
    const parsed = JSON.parse(value) as Partial<FilesPanelDragEntry>;
    if (
      typeof parsed.name !== "string" ||
      parsed.name.length === 0 ||
      typeof parsed.path !== "string" ||
      !isAbsolutePath(parsed.path) ||
      parsed.path.includes("\0") ||
      (parsed.entryKind !== "file" && parsed.entryKind !== "directory")
    ) {
      return null;
    }
    if (
      (parsed.executionTargetId !== undefined && typeof parsed.executionTargetId !== "string") ||
      (parsed.workspaceRoot !== undefined && typeof parsed.workspaceRoot !== "string")
    )
      return null;
    const workspaceItem =
      parsed.workspaceItem === undefined ? undefined : parseWorkspaceItem(parsed.workspaceItem);
    return {
      name: parsed.name,
      path: parsed.path,
      entryKind: parsed.entryKind,
      ...(parsed.executionTargetId ? { executionTargetId: parsed.executionTargetId } : {}),
      ...(parsed.workspaceRoot ? { workspaceRoot: parsed.workspaceRoot } : {}),
      ...(workspaceItem ? { workspaceItem } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Joins a workspace root with a relative entry path and returns an absolute
 * POSIX path. Collapses duplicate slashes and tolerates either side having
 * stray leading/trailing slashes. Falls back to the relative path when the
 * workspace root is unknown (the agent can still resolve it from context).
 */
export function joinWorkspaceEntryPath(
  workspaceRoot: string | null | undefined,
  relativePath: string,
): string {
  if (!workspaceRoot || workspaceRoot.length === 0) {
    return relativePath;
  }
  const root = workspaceRoot.replace(/\/+$/, "");
  const rel = relativePath.replace(/^\/+/, "");
  // A workspace at the filesystem root `/` trims to "", so its own path stays `/`.
  if (rel.length === 0) return root || "/";
  return `${root}/${rel}`;
}

import type { ProjectEntry } from "@bigbud/contracts";
import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails";

export interface DirectoryState {
  entries: ReadonlyArray<ProjectEntry>;
  loading: boolean;
  error: string | null;
  /** The server's structured SSH specifics for `error`, shown behind "Details". */
  sshDetails?: SshErrorDetails | null;
  recovering?: boolean;
  requestPending?: boolean;
}

export const EMPTY_ENTRIES: ReadonlyArray<ProjectEntry> = [];
export const FILES_TREE_WIDTH_STORAGE_KEY = "files_tree_width";
export const FILES_TREE_MIN_WIDTH = 220;
export const FILES_TREE_MAX_WIDTH_FACTOR = 0.6;
export const FILES_TREE_DEFAULT_WIDTH = 280;
export const FILES_TREE_SEPARATOR_WIDTH = 3;
export const FILES_DRAWER_WIDTH_FACTOR = 1 / 3;
export const FILE_PREVIEW_MIN_WIDTH = 452;
/** Narrowest preview kept beside a docked tree (~28 monospace columns); below it the tree overlays. */
export const FILE_PREVIEW_DOCKED_MIN_WIDTH = 240;

export function entryName(entry: ProjectEntry): string {
  const segments = entry.path.split("/");
  return segments.at(-1) ?? entry.path;
}

export function makeAnnotationId(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `code-annotation-${Date.now()}`;
}

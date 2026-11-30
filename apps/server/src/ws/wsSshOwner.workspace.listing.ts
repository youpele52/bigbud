import { IGNORED_DIRECTORY_NAMES } from "../workspace/Layers/WorkspaceEntries.constants.ts";
import { listRemoteWorkspaceDirectory } from "../workspace/Layers/WorkspaceEntries.remote.ts";
import {
  isPathInIgnoredDirectory,
  toSearchableWorkspaceEntry,
} from "../workspace/Layers/WorkspaceEntriesSearch.ts";
import type { WorkspaceDirectoryReadOwnerShape } from "../workspace/Services/WorkspaceDirectoryReadOwner.ts";

/** One owner directory listing as Files entries: tree order, ignore rules and parent paths. */
export function projectDirectoryEntries(
  relativeDir: string,
  entries: Awaited<ReturnType<WorkspaceDirectoryReadOwnerShape["listDirectory"]>>["entries"],
) {
  // An escaped non-UTF-8 name always holds a backslash; it is listed read only (E4a) and the
  // backslash refusal in `resolvePath` keeps it from ever opening another file.
  const undecodable = new Set<string>();
  const listed = listRemoteWorkspaceDirectory(
    entries.flatMap(({ name, directory, nameNotUtf8 }) => {
      if (
        !name ||
        name === "." ||
        name === ".." ||
        name.includes("/") ||
        (name.includes("\\") && !nameNotUtf8) ||
        name.includes("\0")
      ) {
        return [];
      }
      const path = relativeDir ? `${relativeDir}/${name}` : name;
      if (nameNotUtf8) undecodable.add(path);
      return isPathInIgnoredDirectory(path, IGNORED_DIRECTORY_NAMES)
        ? []
        : [
            toSearchableWorkspaceEntry({
              path,
              kind: directory ? "directory" : "file",
              ...(relativeDir ? { parentPath: relativeDir } : {}),
            }),
          ];
    }),
    relativeDir,
  );
  // The listed entries are fresh objects, so flag them in place.
  for (const entry of listed) {
    if (undecodable.has(entry.path)) Object.assign(entry, { nameNotUtf8: true });
  }
  return listed;
}

import type { ExecutionTargetId } from "@bigbud/contracts/core/baseSchemas";
import { RECENT_FOLDER_LIMIT } from "./filesPanel.history";

export interface FilesPanelRecentFolder {
  readonly root: string;
  readonly path: string;
  readonly executionTargetId?: ExecutionTargetId | undefined;
}

function folderWorkspace(key: string): { root: string; executionTargetId: string } | null {
  const separator = key.lastIndexOf("::");
  if (separator < 0) return null;
  const head = key.slice(0, separator);
  const executionTargetId = key.slice(separator + 2);
  if (head.startsWith("chat:")) return { root: head.slice("chat:".length), executionTargetId };
  if (!head.startsWith("project:")) return null;
  const rootSeparator = head.indexOf(":", "project:".length);
  return rootSeparator < 0 ? null : { root: head.slice(rootSeparator + 1), executionTargetId };
}

export function normalizeRecentFolders(
  value: unknown,
): Record<string, ReadonlyArray<FilesPanelRecentFolder>> {
  if (typeof value !== "object" || value === null) return {};
  return Object.fromEntries(
    Object.entries(value)
      .filter((entry): entry is [string, unknown[]] => Array.isArray(entry[1]))
      .map(([key, folders]): [string, ReadonlyArray<FilesPanelRecentFolder>] => {
        const workspace = folderWorkspace(key);
        const normalized = folders.flatMap((folder): FilesPanelRecentFolder[] => {
          if (typeof folder === "string") {
            return workspace
              ? [
                  {
                    root: workspace.root,
                    path: folder,
                    executionTargetId: workspace.executionTargetId as ExecutionTargetId,
                  },
                ]
              : [];
          }
          if (typeof folder !== "object" || folder === null) return [];
          const candidate = folder as Partial<FilesPanelRecentFolder>;
          return typeof candidate.root === "string" && typeof candidate.path === "string"
            ? [
                {
                  root: candidate.root,
                  path: candidate.path,
                  ...(typeof candidate.executionTargetId === "string"
                    ? { executionTargetId: candidate.executionTargetId as ExecutionTargetId }
                    : {}),
                },
              ]
            : [];
        });
        const unique = normalized.filter(
          (folder, index) =>
            normalized.findIndex(
              (candidate) =>
                candidate.root === folder.root &&
                candidate.path === folder.path &&
                candidate.executionTargetId === folder.executionTargetId,
            ) === index,
        );
        return [key, unique.slice(0, RECENT_FOLDER_LIMIT)];
      })
      .filter(([, folders]) => folders.length > 0),
  );
}

export function visitRecentFolder(
  key: string,
  previous: ReadonlyArray<FilesPanelRecentFolder>,
  destination: FilesPanelRecentFolder,
) {
  const owner = key.startsWith("project:") ? folderWorkspace(key) : null;
  const folders = [destination, ...previous.filter((item) => !sameRecentFolder(item, destination))];
  // The initial project root has no navigation event when the first link opens outside it.
  if (
    owner &&
    !folders.some(
      (item) =>
        item.root === owner.root && (item.executionTargetId ?? "local") === owner.executionTargetId,
    )
  ) {
    return [...folders.slice(0, RECENT_FOLDER_LIMIT - 1), { ...owner, path: "" }];
  }
  return folders.slice(0, RECENT_FOLDER_LIMIT);
}

export function recentFolderId(folder: FilesPanelRecentFolder): string {
  return JSON.stringify([folder.root, folder.executionTargetId ?? null, folder.path]);
}

export function sameRecentFolder(
  left: FilesPanelRecentFolder,
  right: FilesPanelRecentFolder,
): boolean {
  return (
    left.root === right.root &&
    left.path === right.path &&
    left.executionTargetId === right.executionTargetId
  );
}

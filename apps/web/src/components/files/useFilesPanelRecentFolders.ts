import { useEffect, type Dispatch, type SetStateAction } from "react";

import {
  applyDirectoryNavigationRequest,
  matchesDirectoryNavigationWorkspace,
} from "./FilesPanel.logic";

interface DirectoryNavigationRequest {
  readonly path: string;
  readonly workspaceRootOverride: string | null;
  readonly workspaceExecutionTargetIdOverride: string | null;
  readonly requestId: number;
}

interface UseFilesPanelRecentFoldersInput {
  readonly workspaceRoot: string | null;
  readonly executionTargetId: string | undefined;
  readonly workspaceKey: string | null;
  readonly request: DirectoryNavigationRequest | null;
  readonly directoryStateByPath: Readonly<Record<string, unknown>>;
  readonly loadDirectory: (relativePath: string) => void | Promise<void>;
  readonly setExpandedDirectories: Dispatch<SetStateAction<Record<string, boolean>>>;
  readonly recordRecentFolder: (workspaceKey: string, path: string) => void;
  readonly consumeRequest: (requestId: number) => void;
}

export function useFilesPanelRecentFolders({
  workspaceRoot,
  executionTargetId,
  workspaceKey,
  request,
  directoryStateByPath,
  loadDirectory,
  setExpandedDirectories,
  recordRecentFolder,
  consumeRequest,
}: UseFilesPanelRecentFoldersInput) {
  useEffect(() => {
    if (workspaceKey && workspaceRoot) recordRecentFolder(workspaceKey, "");
  }, [recordRecentFolder, workspaceKey, workspaceRoot]);

  useEffect(() => {
    if (!request || !workspaceRoot || !workspaceKey) return;
    if (!matchesDirectoryNavigationWorkspace(request, workspaceRoot, executionTargetId)) return;

    recordRecentFolder(workspaceKey, request.path);
    applyDirectoryNavigationRequest(
      request.path,
      directoryStateByPath,
      loadDirectory,
      setExpandedDirectories,
    );
    consumeRequest(request.requestId);
  }, [
    consumeRequest,
    directoryStateByPath,
    executionTargetId,
    loadDirectory,
    recordRecentFolder,
    request,
    setExpandedDirectories,
    workspaceKey,
    workspaceRoot,
  ]);
}

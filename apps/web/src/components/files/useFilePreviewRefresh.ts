import { useCallback, useEffect, useRef, useState } from "react";

import { readNativeApi } from "../../rpc/nativeApi";
import { useServerConfig } from "../../rpc/serverState";
import { getFilePreviewWatchRelativePath } from "./FilePreview.logic";
import { useFilesPanelRefreshContext } from "./FilesPanelRefreshCoordinator";
import { createDebouncedFilePreviewRefresh } from "./useFilePreviewRefresh.logic";
import { useFilePreviewDiskPoll } from "./useFilePreviewDiskPoll";
import {
  shouldRetryWorkspaceDirectoryWatch,
  supportsWorkspaceDirectoryWatch,
} from "./workspaceWatchCapability";

interface FilePreviewRefreshInput {
  readonly cwd: string;
  readonly relativePath: string;
  readonly executionTargetId?: string | undefined;
}

interface UseFilePreviewRefreshInput extends FilePreviewRefreshInput {
  readonly refreshPreview: () => void;
  /** E4d: the path is a non-UTF-8 entry's listing escape. */
  readonly nameEscaped?: boolean | undefined;
  /** The shown read's size and version: a large file is not re-read on every change. */
  readonly sizeBytes?: number | null;
  readonly readVersion?: number;
}

/**
 * Above this size a change on disk is not re-read automatically (each read moves the whole
 * file, part by part); the preview says it changed and offers Reload. The old single
 * preview's limit, so every file it covered still refreshes by itself.
 */
export const FILE_PREVIEW_AUTO_REFRESH_MAX_BYTES = 5 * 1024 * 1024;

export function buildFilePreviewWatchInput({
  cwd,
  relativePath,
  executionTargetId,
}: FilePreviewRefreshInput) {
  const watchRelativePath = getFilePreviewWatchRelativePath(relativePath);

  return {
    cwd,
    ...(executionTargetId ? { executionTargetId } : {}),
    ...(watchRelativePath ? { relativePath: watchRelativePath } : {}),
  };
}

/**
 * Refreshes the preview when its file changes. A file over
 * `FILE_PREVIEW_AUTO_REFRESH_MAX_BYTES` is only flagged: `changedOnDisk` until the next read
 * lands, and `reload` reads it again.
 */
export function useFilePreviewRefresh({
  cwd,
  relativePath,
  executionTargetId,
  refreshPreview: readAgain,
  sizeBytes = null,
  readVersion = 0,
  nameEscaped,
}: UseFilePreviewRefreshInput) {
  const manual = sizeBytes !== null && sizeBytes > FILE_PREVIEW_AUTO_REFRESH_MAX_BYTES;
  const readKey = `${JSON.stringify([executionTargetId ?? null, cwd, relativePath])}@${readVersion}`;
  const [changedRead, setChangedRead] = useState<string | null>(null);
  const refreshPreview = useCallback(() => {
    if (manual) setChangedRead(readKey);
    else readAgain();
  }, [manual, readAgain, readKey]);
  const reload = useCallback(() => {
    setChangedRead(null);
    readAgain();
  }, [readAgain]);
  const refreshContext = useFilesPanelRefreshContext();
  const serverConfig = useServerConfig();
  const remoteAgentWatchEnabled = supportsWorkspaceDirectoryWatch(
    executionTargetId,
    serverConfig?.workspaceCapabilities,
  );
  const debouncedRefreshRef = useRef(createDebouncedFilePreviewRefresh(refreshPreview));

  useEffect(() => {
    const refresh = createDebouncedFilePreviewRefresh(refreshPreview);
    debouncedRefreshRef.current = refresh;
    return refresh.cancel;
  }, [refreshPreview]);

  useEffect(() => {
    if (!refreshContext) {
      return;
    }
    return refreshContext.registerPreview({ cwd, relativePath, refreshPreview });
  }, [cwd, refreshContext, refreshPreview, relativePath]);

  useEffect(() => {
    const api = readNativeApi();
    if (!api || !remoteAgentWatchEnabled || refreshContext) {
      return;
    }

    let active = true;
    const scheduleRefresh = () => {
      if (active) debouncedRefreshRef.current.schedule();
    };

    const unsubscribe = api.projects.onDirectoryChange(
      buildFilePreviewWatchInput({ cwd, relativePath, executionTargetId }),
      scheduleRefresh,
      {
        onResubscribe: scheduleRefresh,
        shouldRetry: shouldRetryWorkspaceDirectoryWatch,
      },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [cwd, executionTargetId, refreshContext, relativePath, remoteAgentWatchEnabled]);

  // E4d: Direct SSH has no watcher; the open file's size and mtime are polled instead.
  useFilePreviewDiskPoll({
    cwd,
    relativePath,
    executionTargetId,
    nameEscaped,
    readVersion,
    onChanged: () => debouncedRefreshRef.current.schedule(),
  });

  // Cleared by any newer read (its version differs) or another file.
  return { changedOnDisk: changedRead === readKey, reload };
}

import type { ProjectEntry, ThreadId } from "@bigbud/contracts";
import { isBuiltInChatsProject } from "@bigbud/contracts/constants/project.constant";
import { isRemoteExecutionTargetId } from "@bigbud/contracts/core/baseSchemas";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTheme } from "../../hooks/useTheme";
import { useResolvedWorkspace } from "../../hooks/useResolvedWorkspace";
import { useFilesPanelStore } from "../../stores/files/filesPanel.store";
import { canMoveFileHistory, EMPTY_FILE_HISTORY } from "../../stores/files/filesPanel.history";
import { FilesPanelContextMenu, useFilesPanelContextMenu } from "./FilesPanel.contextMenu";
import { notifyRemovedFileHistoryEntries } from "./FilesPanel.historyNotification";
import {
  applyFileOpenRequest,
  applyPreviewDirectoryNavigation,
  createFilesPanelPreviewLoadErrorHandler,
  openFilesPanelEntry,
} from "./FilesPanel.logic";
import { EMPTY_ENTRIES } from "./FilesPanel.shared";
import { useFilesPanelCodeAnnotation } from "./useFilesPanelCodeAnnotation";
import { useFilesPanelEntryActionsUi } from "./FilesPanel.entryActions";
import { renderFilesPanelTreeBody } from "./FilesPanel.body";
import { FilesPanelRefreshCoordinator } from "./FilesPanelRefreshCoordinator";
import { useFilesPanelNativeUploadRefresh } from "./FilesPanel.nativeUploadRefresh";
import { useFilesPanelDirectoryLoader } from "./useFilesPanelDirectoryLoader";
import { useFilesPanelRecentFolders } from "./useFilesPanelRecentFolders";
import { useFilesPanelSwipeNavigation } from "./useFilesPanelSwipeNavigation";
import {
  useFilesPanelAuxNavigation,
  useFilesPanelHistory,
  useFilesPanelScrollPersistence,
} from "./useFilesPanelHistory";
import {
  createFilesPanelWorkspaceKeys,
  resolveFilesPanelWorkspaceRootOverride,
} from "./FilesPanel.workspace";
import { FileOpenTargetContext } from "./fileOpenTarget.context";
import { renderFilesPanelPreviewBody } from "./FilesPanel.previewBody";
import { pruneRemovedPaths } from "./FilesPanel.pathState";

interface FilesPanelProps {
  activeThreadId?: ThreadId | null;
  visible?: boolean;
}

export const FilesPanelContent = memo(function FilesPanelContent({
  activeThreadId,
  visible = true,
}: FilesPanelProps) {
  const previewPath = useFilesPanelStore((state) => state.previewPath);
  const filesWorkspaceKey = useFilesPanelStore((state) => state.workspaceKey);
  const previewPosition = useFilesPanelStore((state) => state.previewPosition);
  const fileOpenRequest = useFilesPanelStore((state) => state.fileOpenRequest);
  const requestedWorkspaceRoot = useFilesPanelStore((state) => state.workspaceRootOverride);
  const workspaceExecutionTargetIdOverride = useFilesPanelStore(
    (state) => state.workspaceExecutionTargetIdOverride,
  );
  const directoryNavigationRequest = useFilesPanelStore(
    (state) => state.directoryNavigationRequest,
  );
  const histories = useFilesPanelStore((state) => state.histories);
  const setWorkspaceKey = useFilesPanelStore((state) => state.setWorkspaceKey);
  const recordRecentFolder = useFilesPanelStore((state) => state.recordRecentFolder);
  const openPreview = useFilesPanelStore((state) => state.openPreview);
  const consumeFileOpenRequest = useFilesPanelStore((state) => state.consumeFileOpenRequest);
  const consumeDirectoryNavigationRequest = useFilesPanelStore(
    (state) => state.consumeDirectoryNavigationRequest,
  );
  const closePreview = useFilesPanelStore((state) => state.closePreview);
  const removeHistoryPaths = useFilesPanelStore((state) => state.removeHistoryPaths);
  const setPreviewPath = useFilesPanelStore((state) => state.setPreviewPath);
  const setPreviewPosition = useFilesPanelStore((state) => state.setPreviewPosition);
  const {
    project,
    cwd: workspaceRoot,
    executionTargetId: workspaceExecutionTargetId,
  } = useResolvedWorkspace(activeThreadId);
  const workspaceRootOverride = resolveFilesPanelWorkspaceRootOverride({
    requestedRoot: requestedWorkspaceRoot,
    requestedExecutionTargetId: workspaceExecutionTargetIdOverride,
    workspaceRoot,
    workspaceExecutionTargetId,
  });
  const { resolvedTheme } = useTheme();
  const activeWorkspaceRoot = workspaceRootOverride ?? workspaceRoot;
  const regularProject = project && !isBuiltInChatsProject(project.id) ? project : undefined;
  const activeWorkspaceExecutionTargetId =
    workspaceRootOverride === null
      ? (workspaceExecutionTargetIdOverride ?? workspaceExecutionTargetId)
      : (workspaceExecutionTargetIdOverride ?? undefined);
  const activeProjectName = workspaceRootOverride === null ? regularProject?.name : undefined;
  const { workspaceKey, recentFolderWorkspaceKey } = createFilesPanelWorkspaceKeys({
    ...(regularProject && workspaceRootOverride === null ? { projectId: regularProject.id } : {}),
    workspaceRoot: activeWorkspaceRoot,
    executionTargetId: activeWorkspaceExecutionTargetId,
    isolatedId: activeThreadId ?? undefined,
  });
  const activeHistory = histories[workspaceKey] ?? EMPTY_FILE_HISTORY;
  const activeHistoryEntry = activeHistory.entries[activeHistory.index];
  const panelContainerRef = useRef<HTMLDivElement>(null);
  const previewPathRef = useRef<string | null>(previewPath);
  const previewPositionRef = useRef(previewPosition);
  const [expandedDirectories, setExpandedDirectories] = useState<Record<string, boolean>>({});
  const handleDirectoryEntriesRemoved = useCallback(
    (paths: ReadonlyArray<string>) => {
      setExpandedDirectories((current) => pruneRemovedPaths(current, paths));
      notifyRemovedFileHistoryEntries(removeHistoryPaths(workspaceKey, paths));
    },
    [removeHistoryPaths, workspaceKey],
  );
  const { directoryStateByPath, setDirectoryStateByPath, loadDirectory } =
    useFilesPanelDirectoryLoader({
      workspaceRoot: activeWorkspaceRoot,
      workspaceExecutionTargetId: activeWorkspaceExecutionTargetId,
      previewPathRef,
      previewPositionRef,
      setPreviewPath,
      setPreviewPosition,
      onEntriesRemoved: handleDirectoryEntriesRemoved,
      workspaceKey,
    });
  const onNativeUploadStarted = useFilesPanelNativeUploadRefresh({
    executionTargetId: activeWorkspaceExecutionTargetId,
    workspaceRoot: activeWorkspaceRoot,
    loadDirectory,
  });
  const directoryStateByPathRef = useRef(directoryStateByPath);
  directoryStateByPathRef.current = directoryStateByPath;
  const { contextMenuState, openContextMenu, closeContextMenu } = useFilesPanelContextMenu();
  const { navigation, removePreviewIfMissing, restoreCurrentPreview, rootDirectoryState } =
    useFilesPanelHistory({
      workspaceKey,
      workspaceRoot: activeWorkspaceRoot,
      workspaceExecutionTargetId: activeWorkspaceExecutionTargetId,
      directoryStateByPath,
    });
  const persistScrollPosition = useFilesPanelScrollPersistence(workspaceKey, previewPath);

  const handlePreviewLoadError = useMemo(
    () => createFilesPanelPreviewLoadErrorHandler(previewPath, removePreviewIfMissing),
    [previewPath, removePreviewIfMissing],
  );

  useEffect(() => {
    previewPathRef.current = previewPath;
    previewPositionRef.current = previewPosition;
  }, [previewPath, previewPosition]);

  useEffect(() => {
    setWorkspaceKey(workspaceKey);
    setExpandedDirectories({});
    setDirectoryStateByPath({});
    void restoreCurrentPreview();
  }, [
    activeWorkspaceRoot,
    restoreCurrentPreview,
    setDirectoryStateByPath,
    setWorkspaceKey,
    workspaceKey,
  ]);

  useEffect(() => {
    if (!fileOpenRequest || filesWorkspaceKey !== workspaceKey) return;

    applyFileOpenRequest({
      request: fileOpenRequest,
      directoryStateByPath: directoryStateByPathRef.current,
      loadDirectory,
      setExpandedDirectories,
      openPreview,
      consumeRequest: consumeFileOpenRequest,
    });
  }, [
    consumeFileOpenRequest,
    fileOpenRequest,
    filesWorkspaceKey,
    loadDirectory,
    openPreview,
    workspaceKey,
  ]);

  useEffect(() => {
    if (!previewPath || filesWorkspaceKey !== workspaceKey) return;

    applyPreviewDirectoryNavigation(
      previewPath,
      directoryStateByPathRef.current,
      loadDirectory,
      setExpandedDirectories,
    );
  }, [filesWorkspaceKey, loadDirectory, previewPath, workspaceKey]);

  const canNavigateHistory = useCallback(
    (direction: -1 | 1) => canMoveFileHistory(activeHistory, direction),
    [activeHistory],
  );
  useFilesPanelAuxNavigation(panelContainerRef, canNavigateHistory, navigation.byHistory);
  useFilesPanelSwipeNavigation(panelContainerRef, canNavigateHistory, navigation.byHistory);

  useFilesPanelRecentFolders({
    workspaceRoot: activeWorkspaceRoot,
    executionTargetId: activeWorkspaceExecutionTargetId,
    workspaceKey: recentFolderWorkspaceKey,
    request: directoryNavigationRequest,
    directoryStateByPath,
    loadDirectory,
    setExpandedDirectories,
    recordRecentFolder,
    consumeRequest: consumeDirectoryNavigationRequest,
  });

  useEffect(() => {
    if (!activeWorkspaceRoot) return;
    if (directoryStateByPath[""] !== undefined) return;
    void loadDirectory("");
  }, [activeWorkspaceRoot, directoryStateByPath, loadDirectory]);

  const sortedRootEntries = rootDirectoryState?.entries ?? EMPTY_ENTRIES;
  const showRootLoading = rootDirectoryState?.loading && sortedRootEntries.length === 0;
  const previewTargetLine = previewPosition?.line;

  const handleOpenFile = useCallback(
    (entry: ProjectEntry) => {
      if (!activeWorkspaceRoot) return;
      openFilesPanelEntry(
        entry,
        activeWorkspaceRoot,
        setPreviewPath,
        setPreviewPosition,
        (path) => openPreview({ path, position: null, scrollTop: null }),
        activeWorkspaceExecutionTargetId,
      );
    },
    [
      activeWorkspaceExecutionTargetId,
      activeWorkspaceRoot,
      openPreview,
      setPreviewPath,
      setPreviewPosition,
    ],
  );

  const handleCreateCodeAnnotation = useFilesPanelCodeAnnotation({
    activeThreadId,
    activeWorkspaceRoot,
    activeProjectName,
    previewPath,
  });
  const entryUi = useFilesPanelEntryActionsUi({
    workspaceRoot: activeWorkspaceRoot,
    executionTargetId: activeWorkspaceExecutionTargetId,
    expandedDirectories,
    loadDirectory,
    onOpenFile: handleOpenFile,
    resolvedTheme,
  });
  const { noteDirectoryToggled } = entryUi;
  const handleToggleDirectory = useCallback(
    (entry: ProjectEntry) => {
      noteDirectoryToggled(entry.path);
      setExpandedDirectories((current) => ({
        ...current,
        [entry.path]: !(current[entry.path] ?? false),
      }));
      if (directoryStateByPath[entry.path] === undefined) {
        void loadDirectory(entry.path);
      }
    },
    [directoryStateByPath, loadDirectory, noteDirectoryToggled],
  );

  const handleSearchMatch = useCallback(
    (line: number) => setPreviewPosition({ line, column: null }),
    [setPreviewPosition],
  );

  const handleRetryDirectory = useCallback(
    (path: string) => void loadDirectory(path, { force: true }),
    [loadDirectory],
  );
  const treeBody = useMemo(() => {
    return renderFilesPanelTreeBody({
      showLoading: showRootLoading,
      remote: isRemoteExecutionTargetId(activeWorkspaceExecutionTargetId),
      recovering: rootDirectoryState?.recovering,
      requestPending: rootDirectoryState?.requestPending,
      onRetryDirectory: handleRetryDirectory,
      onNativeUploadStarted,
      error: rootDirectoryState?.error,
      sshDetails: rootDirectoryState?.sshDetails,
      executionTargetId: activeWorkspaceExecutionTargetId,
      entries: sortedRootEntries,
      pendingEntry: entryUi.pendingEntrySlot,
      workspaceRoot: activeWorkspaceRoot,
      previewPath,
      resolvedTheme,
      expandedDirectories,
      directoryStateByPath,
      onToggleDirectory: handleToggleDirectory,
      onOpenFile: handleOpenFile,
      onOpenContextMenu: openContextMenu,
    });
  }, [
    directoryStateByPath,
    expandedDirectories,
    handleOpenFile,
    handleToggleDirectory,
    handleRetryDirectory,
    onNativeUploadStarted,
    activeWorkspaceExecutionTargetId,
    openContextMenu,
    previewPath,
    resolvedTheme,
    rootDirectoryState,
    showRootLoading,
    sortedRootEntries,
    activeWorkspaceRoot,
    entryUi.pendingEntrySlot,
  ]);

  const panelBody = useMemo(() => {
    return renderFilesPanelPreviewBody({
      workspaceRoot: activeWorkspaceRoot,
      previewPath,
      treeBody,
      history: activeHistory,
      historyEntry: activeHistoryEntry,
      targetLine: previewTargetLine,
      executionTargetId: activeWorkspaceExecutionTargetId,
      projectName: activeProjectName,
      workspaceKey,
      recentFolderWorkspace:
        recentFolderWorkspaceKey && activeWorkspaceRoot
          ? {
              key: recentFolderWorkspaceKey,
              root: activeWorkspaceRoot,
              executionTargetId: activeWorkspaceExecutionTargetId,
            }
          : null,
      contextMenuOpen: contextMenuState !== null,
      visible,
      headerActions: entryUi.headerActions,
      revealTreeSignal: entryUi.revealTreeSignal,
      onNavigateBack: navigation.back,
      onNavigateForward: navigation.forward,
      onClose: closePreview,
      onPreviewLoadError: handlePreviewLoadError,
      onScrollPositionChange: persistScrollPosition,
      onCreateAnnotation: activeThreadId ? handleCreateCodeAnnotation : undefined,
      onSearchMatch: handleSearchMatch,
    });
  }, [
    activeThreadId,
    activeHistory,
    activeHistoryEntry,
    closePreview,
    contextMenuState,
    handleCreateCodeAnnotation,
    navigation,
    handleSearchMatch,
    handlePreviewLoadError,
    previewPath,
    previewTargetLine,
    persistScrollPosition,
    activeProjectName,
    treeBody,
    activeWorkspaceExecutionTargetId,
    activeWorkspaceRoot,
    workspaceKey,
    recentFolderWorkspaceKey,
    visible,
    entryUi.headerActions,
    entryUi.revealTreeSignal,
  ]);

  return (
    <FileOpenTargetContext.Provider value={activeWorkspaceExecutionTargetId}>
      <div ref={panelContainerRef} className="flex h-full min-h-0 flex-col">
        <div className="min-h-0 flex-1 overflow-hidden">
          <FilesPanelRefreshCoordinator
            workspaceRoot={activeWorkspaceRoot}
            workspaceExecutionTargetId={activeWorkspaceExecutionTargetId}
            previewPath={previewPath}
            expandedDirectories={expandedDirectories}
            directoryStateByPath={directoryStateByPath}
            loadDirectory={loadDirectory}
          >
            {panelBody}
          </FilesPanelRefreshCoordinator>
        </div>
        <FilesPanelContextMenu
          contextMenuState={contextMenuState}
          workspaceRoot={activeWorkspaceRoot ?? undefined}
          threadId={workspaceRootOverride === null ? activeThreadId : null}
          onClose={closeContextMenu}
          {...entryUi.contextMenuDelete}
        />
        {entryUi.deleteDialog}
      </div>
    </FileOpenTargetContext.Provider>
  );
});

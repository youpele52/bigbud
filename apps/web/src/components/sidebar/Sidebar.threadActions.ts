import { useCallback, type MouseEvent } from "react";
import { type ThreadId } from "@bigbud/contracts";
import { isMacPlatform } from "../../lib/utils";
import { useThreadSelectionStore } from "../../stores/thread";
import { useThreadActions } from "../../hooks/useThreadActions";
import { useSidebar } from "../ui/sidebar";
import { readNativeApi } from "../../rpc/nativeApi";
import { toastManager } from "../ui/toast";
import { useSidebarThreadDeleteActions } from "./Sidebar.threadActions.delete";
import { useSidebarThreadClipboardActions } from "./Sidebar.threadActions.clipboard";
import { useSidebarThreadRenameActions } from "./Sidebar.threadActions.rename";
import type {
  SidebarThreadActionsInput,
  SidebarThreadActionsOutput,
} from "./Sidebar.threadActions.types";
import { buildInyosiraMoveMenuItem, runInyosiraMenuAction } from "./Sidebar.inyosira.menu";
import {
  buildThreadContextMenuItems,
  resolveThreadElevatorSummary,
} from "./Sidebar.threadActions.menu";
import { useStore } from "../../stores/main";
import {
  readRemoteTargetMenuItems,
  runRemoteTargetMenuAction,
} from "../../stores/remoteAccess/remoteTargetActions.menu";
import { acknowledgeThreadOpen } from "../../lib/threadOrganizationAcknowledge";
import { requestNewThreadTitle } from "./Sidebar.threadActions.generation";
import { resolveWorkspaceExecutionTargetId } from "../../lib/providerExecutionTargets";
import {
  isRemoteExecutionTargetId,
  isSshExecutionTargetId,
} from "./Sidebar.remoteWorkspaces.logic";

/** Encapsulates all thread-level actions for the sidebar. */
export function useSidebarThreadActions({
  sidebarThreadsById,
  projectCwdById: _projectCwdById,
  appSettings,
  navigateToThreadRoute,
  cancelProjectRename,
  openRemoteWorkspaceEditDialog,
}: SidebarThreadActionsInput): SidebarThreadActionsOutput {
  const selectedThreadIds = useThreadSelectionStore((s) => s.selectedThreadIds);
  const toggleThreadSelection = useThreadSelectionStore((s) => s.toggleThread);
  const rangeSelectTo = useThreadSelectionStore((s) => s.rangeSelectTo);
  const clearSelection = useThreadSelectionStore((s) => s.clearSelection);
  const removeFromSelection = useThreadSelectionStore((s) => s.removeFromSelection);
  const setSelectionAnchor = useThreadSelectionStore((s) => s.setAnchor);
  const { archiveThread, deleteThread, branchThread } = useThreadActions();
  const { isMobile, setOpenMobile } = useSidebar();
  const closeMobileSidebar = useCallback(() => {
    if (isMobile) setOpenMobile(false);
  }, [isMobile, setOpenMobile]);
  const {
    renamingThreadId,
    setRenamingThreadId,
    renamingTitle,
    setRenamingTitle,
    renamingCommittedRef,
    cancelRename,
    onRenamingInputMount,
    hasRenameCommitted,
    markRenameCommitted,
    commitRename,
  } = useSidebarThreadRenameActions({
    sidebarThreadsById,
    navigateToThreadRoute,
    cancelProjectRename,
  });
  const {
    pendingDeleteConfirmation,
    setPendingDeleteConfirmation,
    dismissPendingDeleteConfirmation,
    requestThreadDelete,
    confirmPendingDeleteThreads,
  } = useSidebarThreadDeleteActions({
    confirmThreadDelete: appSettings.confirmThreadDelete,
    sidebarThreadsById,
    deleteThread,
    removeFromSelection,
  });

  const { copyElevatorSummaryToClipboard, copyThreadIdToClipboard, copyPathToClipboard } =
    useSidebarThreadClipboardActions();

  const attemptArchiveThread = useCallback(
    async (threadId: ThreadId) => {
      try {
        await archiveThread(threadId);
      } catch (error) {
        toastManager.add({
          type: "error",
          title: "Failed to archive thread",
          description: error instanceof Error ? error.message : "An error occurred.",
        });
      }
    },
    [archiveThread],
  );

  const toggleFavoriteThread = useCallback(
    async (threadId: ThreadId) => {
      const pinned = (sidebarThreadsById[threadId]?.pinnedAt ?? null) === null;

      const api = readNativeApi();
      if (!api) return;
      try {
        await api.server.setThreadPinned({ threadId, pinned });
      } catch (error) {
        const description = error instanceof Error ? error.message : "An error occurred.";
        const limitReached = pinned && description.includes("pin up to");
        toastManager.add({
          type: limitReached ? "warning" : "error",
          title: limitReached
            ? "Pinned limit reached"
            : pinned
              ? "Failed to pin thread"
              : "Failed to unpin thread",
          description,
        });
      }
    },
    [sidebarThreadsById],
  );

  const handleBranchThread = useCallback(
    async (threadId: ThreadId) => {
      try {
        await branchThread(threadId, { navigateToBranch: true });
      } catch (error) {
        toastManager.add({
          type: "error",
          title: "Failed to branch thread",
          description: error instanceof Error ? error.message : "An error occurred.",
        });
      }
    },
    [branchThread],
  );

  const openPrLink = useCallback((event: MouseEvent<HTMLElement>, prUrl: string) => {
    event.preventDefault();
    event.stopPropagation();

    const api = readNativeApi();
    if (!api) {
      toastManager.add({
        type: "error",
        title: "Link opening is unavailable.",
      });
      return;
    }

    void api.shell.openExternal(prUrl).catch((error) => {
      toastManager.add({
        type: "error",
        title: "Unable to open PR link",
        description: error instanceof Error ? error.message : "An error occurred.",
      });
    });
  }, []);

  const navigateToThread = useCallback(
    (threadId: ThreadId) => {
      if (selectedThreadIds.size > 0) {
        clearSelection();
      }
      setSelectionAnchor(threadId);
      closeMobileSidebar();
      acknowledgeThreadOpen(threadId);
      navigateToThreadRoute(threadId);
    },
    [
      clearSelection,
      closeMobileSidebar,
      navigateToThreadRoute,
      selectedThreadIds.size,
      setSelectionAnchor,
    ],
  );

  const handleThreadClick = useCallback(
    (event: MouseEvent, threadId: ThreadId, orderedProjectThreadIds: readonly ThreadId[]) => {
      const isMac = isMacPlatform(navigator.platform);
      const isModClick = isMac ? event.metaKey : event.ctrlKey;
      const isShiftClick = event.shiftKey;

      if (isModClick) {
        event.preventDefault();
        toggleThreadSelection(threadId);
        return;
      }

      if (isShiftClick) {
        event.preventDefault();
        rangeSelectTo(threadId, orderedProjectThreadIds);
        return;
      }

      if (selectedThreadIds.size > 0) {
        clearSelection();
      }
      setSelectionAnchor(threadId);
      closeMobileSidebar();
      navigateToThread(threadId);
    },
    [
      clearSelection,
      closeMobileSidebar,
      navigateToThread,
      rangeSelectTo,
      selectedThreadIds.size,
      setSelectionAnchor,
      toggleThreadSelection,
    ],
  );

  const handleThreadContextMenu = useCallback(
    async (threadId: ThreadId, position: { x: number; y: number }) => {
      const api = readNativeApi();
      if (!api) return;
      const thread = sidebarThreadsById[threadId];
      if (!thread) return;
      const elevatorSummary = resolveThreadElevatorSummary(thread);
      // Same connection controls and handlers as the workspace menu (shared remote actions).
      const project = useStore.getState().projects.find((entry) => entry.id === thread.projectId);
      const remoteItems = readRemoteTargetMenuItems(project ?? { ...thread, id: thread.projectId });
      const projectTarget = project ? resolveWorkspaceExecutionTargetId(project) : null;
      const clicked = await api.contextMenu.show(
        buildThreadContextMenuItems({
          thread,
          remoteItems,
          timestampFormat: appSettings.timestampFormat,
          canEditRemoteWorkspace: isSshExecutionTargetId(projectTarget),
          isRemoteWorkspace: isRemoteExecutionTargetId(projectTarget),
          projectPath: project?.cwd ?? null,
        }),
        position,
      );

      if (await runInyosiraMenuAction(clicked, [threadId])) return;
      if (await runRemoteTargetMenuAction(clicked, thread.projectId)) return;
      if (clicked === "edit-ssh") {
        if (project) openRemoteWorkspaceEditDialog(project);
        return;
      }
      if (clicked === "generate-title") return requestNewThreadTitle(threadId);

      if (clicked === "rename") {
        cancelProjectRename();
        setRenamingThreadId(threadId);
        setRenamingTitle(thread.title);
        renamingCommittedRef.current = false;
        return;
      }

      if (clicked === "branch") {
        await handleBranchThread(threadId);
        return;
      }

      if (clicked === "favorite") {
        await toggleFavoriteThread(threadId);
        return;
      }

      if (clicked === "archive") {
        const shouldArchive =
          !appSettings.confirmThreadArchive ||
          (await api.dialogs.confirm(`Archive thread "${thread.title}"?`));
        if (!shouldArchive) {
          return;
        }
        await attemptArchiveThread(threadId);
        return;
      }

      if (clicked === "copy-elevator-summary") {
        if (!elevatorSummary) return;
        copyElevatorSummaryToClipboard(elevatorSummary, { summary: elevatorSummary });
        return;
      }
      if (clicked === "copy-path") {
        try {
          const { path } = await api.server.exportThreadContext({ threadId });
          copyPathToClipboard(path, { path });
        } catch {
          toastManager.add({
            type: "error",
            title: "Path unavailable",
            description: "Failed to export thread context path.",
          });
        }
        return;
      }
      if (clicked === "copy-project-path") {
        if (project?.cwd) copyPathToClipboard(project.cwd, { path: project.cwd });
        return;
      }
      if (clicked === "copy-thread-id") {
        copyThreadIdToClipboard(threadId, { threadId });
        return;
      }
      if (clicked !== "delete") return;
      await requestThreadDelete(threadId);
    },
    [
      cancelProjectRename,
      appSettings.confirmThreadArchive,
      appSettings.timestampFormat,
      attemptArchiveThread,
      copyElevatorSummaryToClipboard,
      copyPathToClipboard,
      copyThreadIdToClipboard,
      handleBranchThread,
      openRemoteWorkspaceEditDialog,
      requestThreadDelete,
      renamingCommittedRef,
      setRenamingThreadId,
      setRenamingTitle,
      sidebarThreadsById,
      toggleFavoriteThread,
    ],
  );

  const handleMultiSelectContextMenu = useCallback(
    async (position: { x: number; y: number }) => {
      const api = readNativeApi();
      if (!api) return;
      const ids = [...selectedThreadIds];
      if (ids.length === 0) return;
      const count = ids.length;

      const clicked = await api.contextMenu.show(
        [
          buildInyosiraMoveMenuItem(null),
          { id: "separator-delete", label: "", separator: true },
          { id: "delete", label: `Delete (${count})`, destructive: true },
        ],
        position,
      );

      if (await runInyosiraMenuAction(clicked, ids)) return;
      if (clicked !== "delete") return;

      if (appSettings.confirmThreadDelete) {
        setPendingDeleteConfirmation({
          title: `Delete ${count} thread${count === 1 ? "" : "s"}?`,
          description:
            "This deletes only the selected threads and their bigbud-managed resources. Child threads remain available as standalone threads.",
          threadIds: ids,
        });
        return;
      }

      const deletedIds = new Set<ThreadId>();
      for (const id of ids) {
        await deleteThread(id, { deletedThreadIds: new Set(ids) });
        deletedIds.add(id);
      }
      removeFromSelection([...deletedIds]);
    },
    [
      appSettings.confirmThreadDelete,
      deleteThread,
      removeFromSelection,
      selectedThreadIds,
      setPendingDeleteConfirmation,
    ],
  );

  return {
    renamingThreadId,
    renamingTitle,
    setRenamingTitle,
    onRenamingInputMount,
    hasRenameCommitted,
    markRenameCommitted,
    cancelRename,
    commitRename,
    attemptArchiveThread,
    branchThread: handleBranchThread,
    toggleFavoriteThread,
    pendingDeleteConfirmation,
    dismissPendingDeleteConfirmation,
    confirmPendingDeleteThreads,
    requestThreadDelete,
    selectedThreadIds,
    clearSelection,
    handleThreadClick,
    navigateToThread,
    handleThreadContextMenu,
    handleMultiSelectContextMenu,
    openPrLink,
  };
}

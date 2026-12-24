import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";

import type { ExecutionTargetId } from "@bigbud/contracts/core/baseSchemas";
import { readNativeApi } from "../../rpc/nativeApi";
import { openDirectoryInFilesPanel } from "../../stores/files/filesPanel.coordinator";
import { lookupFilesPanelEntryKind } from "../../stores/files/filesPanel.entryKind";
import { canMoveFileHistory } from "../../stores/files/filesPanel.history";
import { useFilesPanelStore } from "../../stores/files/filesPanel.store";
import { notifyRemovedFileHistoryEntries } from "./FilesPanel.historyNotification";
import { isConfirmedMissingWorkspacePathError } from "./FilesPanel.errors";
import type { DirectoryState } from "./FilesPanel.shared";

interface FilesPanelHistoryInput {
  readonly workspaceKey: string;
  readonly workspaceRoot: string | null;
  readonly workspaceExecutionTargetId?: string | undefined;
  readonly directoryStateByPath: Record<string, DirectoryState>;
}

export type WorkspaceEntryKind = "file" | "directory" | "missing" | "unknown";

export function useFilesPanelAuxNavigation(
  panelRef: RefObject<HTMLElement | null>,
  canNavigate: (direction: -1 | 1) => boolean,
  navigate: (direction: -1 | 1) => void,
) {
  useEffect(() => {
    const handleMouseDown = (event: MouseEvent) => {
      const direction = filesPanelNavigationDirection(event.button);
      if (direction === null) return;
      event.preventDefault();
      if (canNavigate(direction)) navigate(direction);
    };
    const panel = panelRef.current;
    panel?.addEventListener("mousedown", handleMouseDown);
    return () => panel?.removeEventListener("mousedown", handleMouseDown);
  }, [canNavigate, navigate, panelRef]);

  useEffect(() => {
    const onMenuAction = window.desktopBridge?.onMenuAction;
    if (typeof onMenuAction !== "function") return;

    const unsubscribe = onMenuAction((action) => {
      if (typeof action !== "string") return;
      const direction = filesPanelAppCommandDirection(action);
      if (direction === null || panelRef.current?.closest("[inert]")) return;
      if (canNavigate(direction)) navigate(direction);
    });
    return () => unsubscribe?.();
  }, [canNavigate, navigate, panelRef]);
}

export function filesPanelNavigationDirection(button: number): -1 | 1 | null {
  if (button === 3) return -1;
  if (button === 4) return 1;
  return null;
}

export function filesPanelAppCommandDirection(action: string): -1 | 1 | null {
  if (action === "browser-backward") return -1;
  if (action === "browser-forward") return 1;
  return null;
}

export function useFilesPanelScrollPersistence(workspaceKey: string, path: string | null) {
  const timeoutRef = useRef<number | null>(null);
  const pendingScrollTopRef = useRef<number | null>(null);

  const flush = useCallback(() => {
    if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
    timeoutRef.current = null;
    const scrollTop = pendingScrollTopRef.current;
    pendingScrollTopRef.current = null;
    const state = useFilesPanelStore.getState();
    if (path && scrollTop !== null && state.workspaceKey === workspaceKey) {
      state.updateHistoryEntry(path, { scrollTop });
    }
  }, [path, workspaceKey]);

  useEffect(() => flush, [flush]);

  return useCallback(
    (scrollTop: number) => {
      pendingScrollTopRef.current = scrollTop;
      if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
      timeoutRef.current = window.setTimeout(flush, 150);
    },
    [flush],
  );
}

export function isConfirmedMissingFileError(error: unknown): boolean {
  return isConfirmedMissingWorkspacePathError(error);
}

/** Checks a history entry against the root of the workspace it was recorded in. */
export async function checkWorkspaceEntryKind(
  workspaceRoot: string,
  relativePath: string,
  workspaceExecutionTargetId: string | undefined,
): Promise<WorkspaceEntryKind> {
  const api = readNativeApi();
  if (!api) return "unknown";

  try {
    return (
      (await lookupFilesPanelEntryKind(workspaceRoot, relativePath, workspaceExecutionTargetId)) ??
      "missing"
    );
  } catch (error) {
    return isConfirmedMissingFileError(error) ? "missing" : "unknown";
  }
}

export async function checkFileExists(
  workspaceRoot: string,
  relativePath: string,
  workspaceExecutionTargetId: string | undefined,
): Promise<"exists" | "missing" | "unknown"> {
  const kind = await checkWorkspaceEntryKind(
    workspaceRoot,
    relativePath,
    workspaceExecutionTargetId,
  );
  return kind === "file" || kind === "directory" ? "exists" : kind;
}

export function useFilesPanelHistory({
  workspaceKey,
  workspaceRoot,
  workspaceExecutionTargetId,
  directoryStateByPath,
}: FilesPanelHistoryInput) {
  const rootDirectoryState = directoryStateByPath[""];
  const restoreCurrentPreview = useCallback(async () => {
    if (!workspaceRoot) return;
    const state = useFilesPanelStore.getState();
    if (state.workspaceKey !== workspaceKey || state.previewPath !== null || state.previewDismissed)
      return;
    const navigationRevision = state.directoryNavigationRevision;
    const history = state.histories[workspaceKey];
    const entry = history?.entries[history.index];
    if (!entry) return;

    const kind = await checkWorkspaceEntryKind(
      workspaceRoot,
      entry.path,
      workspaceExecutionTargetId,
    );
    const current = useFilesPanelStore.getState();
    if (
      current.workspaceKey !== workspaceKey ||
      current.previewPath !== null ||
      current.directoryNavigationRevision !== navigationRevision
    )
      return;
    const currentHistory = current.histories[workspaceKey];
    if (currentHistory?.entries[currentHistory.index]?.path !== entry.path) return;
    if (kind === "missing") {
      notifyRemovedFileHistoryEntries(current.removeHistoryPaths(workspaceKey, [entry.path]));
    } else if (kind === "directory") {
      current.removeHistoryPaths(workspaceKey, [entry.path]);
      openDirectoryInFilesPanel(
        entry.path,
        workspaceRoot,
        workspaceExecutionTargetId as ExecutionTargetId | undefined,
      );
    } else if (kind === "file") current.showCurrentPreview();
  }, [workspaceExecutionTargetId, workspaceKey, workspaceRoot]);

  useEffect(() => {
    if (
      !workspaceRoot ||
      !rootDirectoryState ||
      rootDirectoryState.loading ||
      rootDirectoryState.error ||
      rootDirectoryState.requestPending
    )
      return;
    void restoreCurrentPreview();
  }, [restoreCurrentPreview, rootDirectoryState, workspaceRoot]);

  const navigateHistory = useCallback(
    async (direction: -1 | 1) => {
      if (!workspaceRoot) return;
      const intent = useFilesPanelStore.getState();
      if (intent.workspaceKey !== workspaceKey) return;
      const previewPath = intent.previewPath;
      const previewPosition = intent.previewPosition;
      const navigationRevision = intent.directoryNavigationRevision;
      let removedCount = 0;
      while (true) {
        const state = useFilesPanelStore.getState();
        if (state.workspaceKey !== workspaceKey) return;
        const history = state.histories[workspaceKey];
        if (!history || !canMoveFileHistory(history, direction)) {
          notifyRemovedFileHistoryEntries(removedCount);
          return;
        }
        const entry = history.entries[history.index + direction];
        if (!entry) return;

        const kind = await checkWorkspaceEntryKind(
          workspaceRoot,
          entry.path,
          workspaceExecutionTargetId,
        );
        const current = useFilesPanelStore.getState();
        if (
          current.workspaceKey !== workspaceKey ||
          current.previewPath !== previewPath ||
          current.previewPosition !== previewPosition ||
          current.directoryNavigationRevision !== navigationRevision
        ) {
          notifyRemovedFileHistoryEntries(removedCount);
          return;
        }
        const currentHistory = current.histories[workspaceKey];
        if (
          currentHistory?.index !== history.index ||
          currentHistory.entries[currentHistory.index + direction]?.path !== entry.path
        ) {
          return;
        }
        if (kind === "missing") {
          removedCount += current.removeHistoryPaths(workspaceKey, [entry.path]);
          continue;
        }
        if (kind === "directory") {
          current.removeHistoryPaths(workspaceKey, [entry.path]);
          openDirectoryInFilesPanel(
            entry.path,
            workspaceRoot,
            workspaceExecutionTargetId as ExecutionTargetId | undefined,
          );
          notifyRemovedFileHistoryEntries(removedCount);
          return;
        }
        if (kind === "unknown") {
          notifyRemovedFileHistoryEntries(removedCount);
          return;
        }
        current.moveHistory(direction);
        notifyRemovedFileHistoryEntries(removedCount);
        return;
      }
    },
    [workspaceExecutionTargetId, workspaceKey, workspaceRoot],
  );

  const navigateBack = useCallback(() => void navigateHistory(-1), [navigateHistory]);
  const navigateForward = useCallback(() => void navigateHistory(1), [navigateHistory]);
  const navigateByHistory = useCallback(
    (direction: -1 | 1) => void navigateHistory(direction),
    [navigateHistory],
  );

  const removePreviewIfMissing = useCallback(
    async (path: string, error?: unknown) => {
      if (!workspaceRoot) return;
      const confirmedMissingError = error === undefined || isConfirmedMissingFileError(error);
      const isNotFilePreviewError =
        error instanceof Error && /workspace preview target is not a file/i.test(error.message);
      if (error !== undefined && !confirmedMissingError && !isNotFilePreviewError) return;
      const kind = await checkWorkspaceEntryKind(workspaceRoot, path, workspaceExecutionTargetId);
      const state = useFilesPanelStore.getState();
      if (state.workspaceKey !== workspaceKey) return;
      if (kind === "directory" && state.previewPath === path) {
        state.removeHistoryPaths(workspaceKey, [path]);
        openDirectoryInFilesPanel(
          path,
          workspaceRoot,
          workspaceExecutionTargetId as ExecutionTargetId | undefined,
        );
      } else if (kind === "missing" && confirmedMissingError) {
        notifyRemovedFileHistoryEntries(state.removeHistoryPaths(workspaceKey, [path]));
      }
    },
    [workspaceExecutionTargetId, workspaceKey, workspaceRoot],
  );

  const navigation = useMemo(
    () => ({ back: navigateBack, forward: navigateForward, byHistory: navigateByHistory }),
    [navigateBack, navigateByHistory, navigateForward],
  );
  return { navigation, removePreviewIfMissing, restoreCurrentPreview, rootDirectoryState };
}

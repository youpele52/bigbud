import type { PathPosition } from "../../models/editor";
import type { ExecutionTargetId } from "@bigbud/contracts/core/baseSchemas";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { createDebouncedStorage, resolveStorage } from "../../lib/storage";
import {
  createBackendScopedStorage,
  rehydrateOnBackendStorageReady,
} from "../../lib/backendScopedStorage";
import {
  emptyFileHistory,
  FILE_HISTORY_WORKSPACE_LIMIT,
  moveFileHistory,
  normalizeFileHistory,
  openFileInHistory,
  recentFilePaths,
  removeFileFromHistory,
  updateCurrentFileHistoryEntry,
  type FileHistory,
  type FileHistoryEntry,
} from "./filesPanel.history";
import {
  normalizeRecentFolders,
  visitRecentFolder,
  type FilesPanelRecentFolder,
} from "./filesPanel.recentFolders";

const FILE_HISTORY_STORAGE_KEY = "bigbud:file-history:v1";
const fileHistoryStorage = createDebouncedStorage(
  resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
);

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", () => fileHistoryStorage.flush());
}

interface FilesPanelState {
  open: boolean;
  workspaceRootOverride: string | null;
  workspaceExecutionTargetIdOverride: ExecutionTargetId | null;
  previewPath: string | null;
  previewDismissed: boolean;
  previewPosition: PathPosition | null;
  fileOpenRequest: {
    path: string;
    position: PathPosition | null;
    workspaceRootOverride: string | null;
    requestId: number;
  } | null;
  directoryNavigationRequest: {
    path: string;
    workspaceRootOverride: string | null;
    workspaceExecutionTargetIdOverride: ExecutionTargetId | null;
    requestId: number;
  } | null;
  directoryNavigationRevision: number;
  workspaceKey: string | null;
  histories: Record<string, FileHistory>;
  historyKeys: ReadonlyArray<string>;
  recentFolders: Record<string, ReadonlyArray<FilesPanelRecentFolder>>;
  recentFolderKeys: ReadonlyArray<string>;
  setOpen: (open: boolean) => void;
  setWorkspaceRootOverride: (workspaceRootOverride: string | null) => void;
  setPreviewPath: (previewPath: string | null) => void;
  setPreviewPosition: (previewPosition: PathPosition | null) => void;
  requestFileOpen: (
    path: string,
    position: PathPosition | null,
    workspaceRootOverride: string | null,
    workspaceExecutionTargetIdOverride?: ExecutionTargetId | null,
  ) => void;
  requestDirectoryNavigation: (
    path: string,
    workspaceRootOverride: string | null,
    workspaceExecutionTargetIdOverride?: ExecutionTargetId | null,
  ) => void;
  consumeFileOpenRequest: (requestId: number) => void;
  consumeDirectoryNavigationRequest: (requestId: number) => void;
  setWorkspaceKey: (workspaceKey: string | null) => void;
  recordRecentFolder: (workspaceKey: string, folder: FilesPanelRecentFolder) => void;
  openPreview: (entry: FileHistoryEntry) => void;
  closePreview: () => void;
  showCurrentPreview: () => void;
  moveHistory: (delta: number) => void;
  removeHistoryPaths: (workspaceKey: string, paths: ReadonlyArray<string>) => number;
  updateHistoryEntry: (
    path: string,
    update: { scrollTop?: number | null; position?: PathPosition | null },
  ) => void;
}

function updateWorkspaceHistory(
  state: Pick<FilesPanelState, "histories" | "historyKeys">,
  key: string,
  history: FileHistory,
) {
  const histories = { ...state.histories, [key]: history };
  const historyKeys = [...state.historyKeys.filter((candidate) => candidate !== key), key];
  while (historyKeys.length > FILE_HISTORY_WORKSPACE_LIMIT) {
    const evictedKey = historyKeys.shift();
    if (evictedKey) delete histories[evictedKey];
  }
  return { histories, historyKeys };
}

function normalizedPersistedHistories(value: unknown): {
  histories: Record<string, FileHistory>;
  historyKeys: ReadonlyArray<string>;
  recentFolders: Record<string, ReadonlyArray<FilesPanelRecentFolder>>;
  recentFolderKeys: ReadonlyArray<string>;
} {
  if (typeof value !== "object" || value === null)
    return { histories: {}, historyKeys: [], recentFolders: {}, recentFolderKeys: [] };
  const persisted = value as {
    histories?: unknown;
    historyKeys?: unknown;
    recentFolders?: unknown;
    recentFolderKeys?: unknown;
  };
  if (typeof persisted.histories !== "object" || persisted.histories === null) {
    return { histories: {}, historyKeys: [], recentFolders: {}, recentFolderKeys: [] };
  }

  const histories = Object.fromEntries(
    Object.entries(persisted.histories)
      .slice(-FILE_HISTORY_WORKSPACE_LIMIT)
      .map(([key, history]) => [key, normalizeFileHistory(history)]),
  );
  const storedKeys = Array.isArray(persisted.historyKeys)
    ? persisted.historyKeys.filter(
        (key): key is string => typeof key === "string" && histories[key] !== undefined,
      )
    : [];
  const storedKeySet = new Set(storedKeys);
  const historyKeys = [
    ...Object.keys(histories).filter((key) => !storedKeySet.has(key)),
    ...storedKeys,
  ].slice(-FILE_HISTORY_WORKSPACE_LIMIT);
  const recentFolders = Object.fromEntries(
    Object.entries(normalizeRecentFolders(persisted.recentFolders)).slice(
      -FILE_HISTORY_WORKSPACE_LIMIT,
    ),
  );
  const storedFolderKeys = Array.isArray(persisted.recentFolderKeys)
    ? persisted.recentFolderKeys.filter(
        (key): key is string => typeof key === "string" && recentFolders[key] !== undefined,
      )
    : [];
  const storedFolderKeySet = new Set(storedFolderKeys);
  const recentFolderKeys = [
    ...Object.keys(recentFolders).filter((key) => !storedFolderKeySet.has(key)),
    ...storedFolderKeys,
  ].slice(-FILE_HISTORY_WORKSPACE_LIMIT);
  return { histories, historyKeys, recentFolders, recentFolderKeys };
}

export const useFilesPanelStore = create<FilesPanelState>()(
  persist(
    (set) => ({
      open: false,
      workspaceRootOverride: null,
      workspaceExecutionTargetIdOverride: null,
      previewPath: null,
      previewDismissed: false,
      previewPosition: null,
      fileOpenRequest: null,
      directoryNavigationRequest: null,
      directoryNavigationRevision: 0,
      workspaceKey: null,
      histories: {},
      historyKeys: [],
      recentFolders: {},
      recentFolderKeys: [],
      setOpen: (open) => set({ open }),
      setWorkspaceRootOverride: (workspaceRootOverride) => set({ workspaceRootOverride }),
      setPreviewPath: (previewPath) => set({ previewPath }),
      setPreviewPosition: (previewPosition) => set({ previewPosition }),
      requestFileOpen: (
        path,
        position,
        workspaceRootOverride,
        workspaceExecutionTargetIdOverride = null,
      ) =>
        set((state) => ({
          workspaceRootOverride,
          workspaceExecutionTargetIdOverride,
          fileOpenRequest: {
            path,
            position,
            workspaceRootOverride,
            requestId: (state.fileOpenRequest?.requestId ?? 0) + 1,
          },
        })),
      requestDirectoryNavigation: (
        path,
        workspaceRootOverride,
        workspaceExecutionTargetIdOverride = null,
      ) =>
        set((state) => ({
          workspaceRootOverride,
          workspaceExecutionTargetIdOverride,
          directoryNavigationRevision: state.directoryNavigationRevision + 1,
          directoryNavigationRequest: {
            path,
            workspaceRootOverride,
            workspaceExecutionTargetIdOverride,
            requestId: (state.directoryNavigationRequest?.requestId ?? 0) + 1,
          },
        })),
      consumeFileOpenRequest: (requestId) =>
        set((state) =>
          state.fileOpenRequest?.requestId === requestId ? { fileOpenRequest: null } : state,
        ),
      consumeDirectoryNavigationRequest: (requestId) =>
        set((state) =>
          state.directoryNavigationRequest?.requestId === requestId
            ? { directoryNavigationRequest: null }
            : state,
        ),
      setWorkspaceKey: (workspaceKey) =>
        set((state) => ({
          workspaceKey,
          previewPath: null,
          previewPosition: null,
          previewDismissed: state.workspaceKey === workspaceKey && state.previewDismissed,
        })),
      recordRecentFolder: (workspaceKey, folder) =>
        set((state) => {
          if (!workspaceKey) return state;
          const recentFolders = {
            ...state.recentFolders,
            [workspaceKey]: visitRecentFolder(
              workspaceKey,
              state.recentFolders[workspaceKey] ?? [],
              folder,
            ),
          };
          const recentFolderKeys = [
            ...state.recentFolderKeys.filter((key) => key !== workspaceKey),
            workspaceKey,
          ];
          while (recentFolderKeys.length > FILE_HISTORY_WORKSPACE_LIMIT) {
            const evictedKey = recentFolderKeys.shift();
            if (evictedKey) delete recentFolders[evictedKey];
          }
          return { recentFolders, recentFolderKeys };
        }),
      openPreview: (entry) =>
        set((state) => {
          const key = state.workspaceKey;
          if (!key) return state;
          const history = openFileInHistory(state.histories[key] ?? emptyFileHistory(), entry);
          return {
            previewDismissed: false,
            previewPath: entry.path,
            previewPosition: entry.position,
            ...updateWorkspaceHistory(state, key, history),
          };
        }),
      closePreview: () =>
        set((state) => ({
          previewPath: null,
          previewPosition: null,
          previewDismissed: true,
          // Invalidate pending history lookups even if the preview was null when they started.
          directoryNavigationRevision: state.directoryNavigationRevision + 1,
        })),
      showCurrentPreview: () =>
        set((state) => {
          const history = state.workspaceKey ? state.histories[state.workspaceKey] : undefined;
          const entry = history?.entries[history.index];
          return {
            previewDismissed: false,
            previewPath: entry?.path ?? null,
            previewPosition: entry?.position ?? null,
          };
        }),
      moveHistory: (delta) =>
        set((state) => {
          const key = state.workspaceKey;
          if (!key) return state;
          const history = moveFileHistory(state.histories[key] ?? emptyFileHistory(), delta);
          const entry = history.entries[history.index];
          return {
            previewDismissed: false,
            previewPath: entry?.path ?? null,
            previewPosition: entry?.position ?? null,
            ...updateWorkspaceHistory(state, key, history),
          };
        }),
      removeHistoryPaths: (workspaceKey, paths) => {
        let removedCount = 0;
        set((state) => {
          if (paths.length === 0) return state;
          const removesPath = (candidate: string) =>
            paths.some((path) => candidate === path || candidate.startsWith(`${path}/`));
          const currentHistory = state.histories[workspaceKey] ?? emptyFileHistory();
          removedCount = currentHistory.entries.filter((entry) => removesPath(entry.path)).length;
          const removedPaths = recentFilePaths(currentHistory).filter(removesPath);
          if (!removedCount && !removedPaths.length) return state;
          const history = [
            ...new Set([
              ...removedPaths,
              ...currentHistory.entries.map((entry) => entry.path).filter(removesPath),
            ]),
          ].reduce(removeFileFromHistory, currentHistory);
          return {
            ...(state.workspaceKey === workspaceKey &&
            state.previewPath &&
            removesPath(state.previewPath)
              ? { previewPath: null, previewPosition: null }
              : {}),
            ...updateWorkspaceHistory(state, workspaceKey, history),
          };
        });
        return removedCount;
      },
      updateHistoryEntry: (path, update) =>
        set((state) => {
          const key = state.workspaceKey;
          if (!key) return state;
          const currentHistory = state.histories[key] ?? emptyFileHistory();
          const entryIndex =
            currentHistory.entries[currentHistory.index]?.path === path
              ? currentHistory.index
              : currentHistory.entries.findLastIndex((entry) => entry.path === path);
          if (entryIndex < 0) return state;
          const updatedHistory = updateCurrentFileHistoryEntry(
            { entries: currentHistory.entries, index: entryIndex },
            update,
          );
          const history = { ...currentHistory, entries: updatedHistory.entries };
          return {
            ...(update.position !== undefined && state.previewPath === path
              ? { previewPosition: update.position }
              : {}),
            ...updateWorkspaceHistory(state, key, history),
          };
        }),
    }),
    {
      name: FILE_HISTORY_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() => createBackendScopedStorage(fileHistoryStorage)),
      partialize: (state) => ({
        histories: state.histories,
        historyKeys: state.historyKeys,
        recentFolders: state.recentFolders,
        recentFolderKeys: state.recentFolderKeys,
      }),
      merge: (persistedState, currentState) => ({
        ...currentState,
        ...normalizedPersistedHistories(persistedState),
      }),
    },
  ),
);

rehydrateOnBackendStorageReady(useFilesPanelStore);

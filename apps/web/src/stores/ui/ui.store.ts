import { Debouncer } from "@tanstack/react-pacer";
import { type ProjectId, ThreadId } from "@bigbud/contracts";
import { create } from "zustand";
import {
  reorderSidebarAction,
  moveSidebarActionToEdge,
  SIDEBAR_ACTION_IDS,
  SIDEBAR_PRIMARY_GROUP_SIZE,
  type SidebarActionId,
} from "../../components/sidebar/Sidebar.actions.logic";

import {
  PERSISTED_STATE_KEY,
  persistState,
  readPersistedState,
  syncProjects,
} from "./ui.store.projects";
import {
  reorderProjects,
  setSelectedProject,
  setFavouritesExpanded,
  setProjectExpanded,
  toggleProject,
} from "./ui.store.projects.actions";
import {
  sanitizePersistedLastActiveThreadId,
  sanitizePersistedThreadLastVisitedAt,
} from "./ui.store.persistence";
import { type SyncProjectInput, type SyncThreadInput, type UiState } from "./ui.store.types";
import { backendScopedKey, onBackendStorageReady } from "../../lib/backendScopedStorage";

export {
  PERSISTED_STATE_KEY,
  hydratePersistedProjectState,
  persistState,
  readPersistedState,
  syncProjects,
} from "./ui.store.projects";
export {
  reorderProjects,
  setSelectedProject,
  setFavouritesExpanded,
  setProjectExpanded,
  toggleProject,
} from "./ui.store.projects.actions";
export {
  sanitizePersistedLastActiveThreadId,
  sanitizePersistedThreadLastVisitedAt,
} from "./ui.store.persistence";
export type {
  PersistedUiState,
  SyncProjectInput,
  SyncThreadInput,
  UiProjectState,
  UiSidebarState,
  UiState,
  UiThreadState,
} from "./ui.store.types";

const debouncedPersistState = new Debouncer(persistState, { wait: 500 });

function recordsEqual<T>(left: Record<string, T>, right: Record<string, T>): boolean {
  const leftEntries = Object.entries(left);
  const rightEntries = Object.entries(right);
  if (leftEntries.length !== rightEntries.length) {
    return false;
  }
  for (const [key, value] of leftEntries) {
    if (right[key] !== value) {
      return false;
    }
  }
  return true;
}

function nestedBooleanRecordsEqual(
  left: Record<string, Record<string, boolean>>,
  right: Record<string, Record<string, boolean>>,
): boolean {
  const leftEntries = Object.entries(left);
  const rightEntries = Object.entries(right);
  if (leftEntries.length !== rightEntries.length) {
    return false;
  }
  for (const [key, value] of leftEntries) {
    if (!(key in right) || !recordsEqual(value, right[key]!)) {
      return false;
    }
  }
  return true;
}

export function syncThreads(state: UiState, threads: readonly SyncThreadInput[]): UiState {
  const retainedThreadIds = new Set(threads.map((thread) => thread.id));
  const nextThreadLastVisitedAtById = Object.fromEntries(
    Object.entries(state.threadLastVisitedAtById).filter(([threadId]) =>
      retainedThreadIds.has(threadId as ThreadId),
    ),
  );
  for (const thread of threads) {
    if (
      nextThreadLastVisitedAtById[thread.id] === undefined &&
      thread.seedVisitedAt !== undefined &&
      thread.seedVisitedAt.length > 0
    ) {
      nextThreadLastVisitedAtById[thread.id] = thread.seedVisitedAt;
    }
  }
  const nextThreadChangedFilesExpandedById = Object.fromEntries(
    Object.entries(state.threadChangedFilesExpandedById).filter(([threadId]) =>
      retainedThreadIds.has(threadId as ThreadId),
    ),
  );
  if (
    recordsEqual(state.threadLastVisitedAtById, nextThreadLastVisitedAtById) &&
    nestedBooleanRecordsEqual(
      state.threadChangedFilesExpandedById,
      nextThreadChangedFilesExpandedById,
    )
  ) {
    return state;
  }
  return {
    ...state,
    threadLastVisitedAtById: nextThreadLastVisitedAtById,
    threadChangedFilesExpandedById: nextThreadChangedFilesExpandedById,
  };
}

export function markThreadVisited(state: UiState, threadId: ThreadId, visitedAt?: string): UiState {
  const at = visitedAt ?? new Date().toISOString();
  const visitedAtMs = Date.parse(at);
  const previousVisitedAt = state.threadLastVisitedAtById[threadId];
  const previousVisitedAtMs = previousVisitedAt ? Date.parse(previousVisitedAt) : NaN;
  if (
    Number.isFinite(previousVisitedAtMs) &&
    Number.isFinite(visitedAtMs) &&
    previousVisitedAtMs >= visitedAtMs
  ) {
    return state;
  }
  return {
    ...state,
    threadLastVisitedAtById: {
      ...state.threadLastVisitedAtById,
      [threadId]: at,
    },
  };
}

export function setLastActiveThreadId(state: UiState, threadId: ThreadId | null): UiState {
  return state.lastActiveThreadId === threadId ? state : { ...state, lastActiveThreadId: threadId };
}

export function markThreadUnread(
  state: UiState,
  threadId: ThreadId,
  latestTurnCompletedAt: string | null | undefined,
): UiState {
  if (!latestTurnCompletedAt) {
    return state;
  }
  const latestTurnCompletedAtMs = Date.parse(latestTurnCompletedAt);
  if (Number.isNaN(latestTurnCompletedAtMs)) {
    return state;
  }
  const unreadVisitedAt = new Date(latestTurnCompletedAtMs - 1).toISOString();
  if (state.threadLastVisitedAtById[threadId] === unreadVisitedAt) {
    return state;
  }
  return {
    ...state,
    threadLastVisitedAtById: {
      ...state.threadLastVisitedAtById,
      [threadId]: unreadVisitedAt,
    },
  };
}

export function clearThreadUi(state: UiState, threadId: ThreadId): UiState {
  const hasVisitedState = threadId in state.threadLastVisitedAtById;
  const hasChangedFilesState = threadId in state.threadChangedFilesExpandedById;
  if (!hasVisitedState && !hasChangedFilesState) {
    return state;
  }
  const nextThreadLastVisitedAtById = { ...state.threadLastVisitedAtById };
  const nextThreadChangedFilesExpandedById = { ...state.threadChangedFilesExpandedById };
  delete nextThreadLastVisitedAtById[threadId];
  delete nextThreadChangedFilesExpandedById[threadId];
  return {
    ...state,
    threadLastVisitedAtById: nextThreadLastVisitedAtById,
    threadChangedFilesExpandedById: nextThreadChangedFilesExpandedById,
  };
}

export function setThreadChangedFilesExpanded(
  state: UiState,
  threadId: ThreadId,
  turnId: string,
  expanded: boolean,
): UiState {
  const currentThreadState = state.threadChangedFilesExpandedById[threadId] ?? {};
  const currentExpanded = currentThreadState[turnId] ?? false;
  if (currentExpanded === expanded) {
    return state;
  }

  if (!expanded) {
    if (!(turnId in currentThreadState)) {
      return state;
    }

    const nextThreadState = { ...currentThreadState };
    delete nextThreadState[turnId];
    if (Object.keys(nextThreadState).length === 0) {
      const nextState = { ...state.threadChangedFilesExpandedById };
      delete nextState[threadId];
      return {
        ...state,
        threadChangedFilesExpandedById: nextState,
      };
    }

    return {
      ...state,
      threadChangedFilesExpandedById: {
        ...state.threadChangedFilesExpandedById,
        [threadId]: nextThreadState,
      },
    };
  }

  return {
    ...state,
    threadChangedFilesExpandedById: {
      ...state.threadChangedFilesExpandedById,
      [threadId]: {
        ...currentThreadState,
        [turnId]: true,
      },
    },
  };
}

export function setSidebarSectionExpanded(
  state: UiState,
  section: "chatsExpanded" | "projectsExpanded" | "remoteWorkspacesExpanded",
  expanded: boolean,
): UiState {
  return state[section] === expanded ? state : { ...state, [section]: expanded };
}

interface UiStateStore extends UiState {
  setSidebarActionHidden: (id: SidebarActionId, hidden: boolean) => void;
  setAllSidebarActionsHidden: (hidden: boolean) => void;
  reorderSidebarAction: (dragged: SidebarActionId, target: SidebarActionId) => void;
  moveSidebarActionToEdge: (id: SidebarActionId, edge: "top" | "bottom") => void;
  resetSidebarActionOrder: () => void;
  syncProjects: (projects: readonly SyncProjectInput[]) => void;
  syncThreads: (threads: readonly SyncThreadInput[]) => void;
  markThreadVisited: (threadId: ThreadId, visitedAt?: string) => void;
  markThreadUnread: (threadId: ThreadId, latestTurnCompletedAt: string | null | undefined) => void;
  clearThreadUi: (threadId: ThreadId) => void;
  setLastActiveThreadId: (threadId: ThreadId | null) => void;
  setThreadChangedFilesExpanded: (threadId: ThreadId, turnId: string, expanded: boolean) => void;
  setChatsExpanded: (expanded: boolean) => void;
  setFavouritesExpanded: (expanded: boolean) => void;
  setProjectsExpanded: (expanded: boolean) => void;
  setRemoteWorkspacesExpanded: (expanded: boolean) => void;
  toggleProject: (projectId: ProjectId) => void;
  setProjectExpanded: (projectId: ProjectId, expanded: boolean) => void;
  setSelectedProject: (projectId: ProjectId | null) => void;
  reorderProjects: (draggedProjectId: ProjectId, targetProjectId: ProjectId) => void;
}

export const useUiStateStore = create<UiStateStore>((set) => ({
  ...readPersistedState(),
  setSidebarActionHidden: (id, hidden) =>
    set((state) => ({
      hiddenSidebarActions: hidden
        ? [...new Set([...state.hiddenSidebarActions, id])]
        : state.hiddenSidebarActions.filter((entry) => entry !== id),
    })),
  setAllSidebarActionsHidden: (hidden) =>
    set({ hiddenSidebarActions: hidden ? [...SIDEBAR_ACTION_IDS] : [] }),
  reorderSidebarAction: (dragged, target) =>
    set((state) => ({
      sidebarActionOrder: reorderSidebarAction(state.sidebarActionOrder, dragged, target),
    })),
  moveSidebarActionToEdge: (id, edge) =>
    set((state) => ({
      sidebarActionOrder: moveSidebarActionToEdge(state.sidebarActionOrder, id, edge),
    })),
  resetSidebarActionOrder: () =>
    set({
      sidebarActionOrder: [...SIDEBAR_ACTION_IDS],
      sidebarPrimaryGroupSize: SIDEBAR_PRIMARY_GROUP_SIZE,
    }),
  syncProjects: (projects) => set((state) => syncProjects(state, projects)),
  syncThreads: (threads) => set((state) => syncThreads(state, threads)),
  markThreadVisited: (threadId, visitedAt) =>
    set((state) => markThreadVisited(state, threadId, visitedAt)),
  markThreadUnread: (threadId, latestTurnCompletedAt) =>
    set((state) => markThreadUnread(state, threadId, latestTurnCompletedAt)),
  clearThreadUi: (threadId) => set((state) => clearThreadUi(state, threadId)),
  setLastActiveThreadId: (threadId) => set((state) => setLastActiveThreadId(state, threadId)),
  setThreadChangedFilesExpanded: (threadId, turnId, expanded) =>
    set((state) => setThreadChangedFilesExpanded(state, threadId, turnId, expanded)),
  setChatsExpanded: (expanded) =>
    set((state) => setSidebarSectionExpanded(state, "chatsExpanded", expanded)),
  setFavouritesExpanded: (expanded) => set((state) => setFavouritesExpanded(state, expanded)),
  setProjectsExpanded: (expanded) =>
    set((state) => setSidebarSectionExpanded(state, "projectsExpanded", expanded)),
  setRemoteWorkspacesExpanded: (expanded) =>
    set((state) => setSidebarSectionExpanded(state, "remoteWorkspacesExpanded", expanded)),
  toggleProject: (projectId) => set((state) => toggleProject(state, projectId)),
  setProjectExpanded: (projectId, expanded) =>
    set((state) => setProjectExpanded(state, projectId, expanded)),
  setSelectedProject: (projectId) => set((state) => setSelectedProject(state, projectId)),
  reorderProjects: (draggedProjectId, targetProjectId) =>
    set((state) => reorderProjects(state, draggedProjectId, targetProjectId)),
}));

useUiStateStore.subscribe((state, previousState) => {
  debouncedPersistState.maybeExecute(state);
  // An abrupt renderer exit does not fire beforeunload. Commit the active thread now.
  if (state.lastActiveThreadId !== previousState.lastActiveThreadId) debouncedPersistState.flush();
});
// A bound window learns its backend identity after store creation; re-read that backend's state.
// The resulting update also replaces any pending debounced write captured before the identity.
onBackendStorageReady(() => useUiStateStore.setState(readPersistedState()));

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", () => {
    debouncedPersistState.flush();
  });
  window.addEventListener("storage", (event) => {
    if (event.key !== backendScopedKey(PERSISTED_STATE_KEY) || event.newValue === null) {
      return;
    }
    try {
      const parsed = JSON.parse(event.newValue) as {
        lastActiveThreadId?: unknown;
        threadLastVisitedAtById?: Record<string, string>;
      };
      useUiStateStore
        .getState()
        .setLastActiveThreadId(sanitizePersistedLastActiveThreadId(parsed.lastActiveThreadId));
      const incoming = sanitizePersistedThreadLastVisitedAt(parsed.threadLastVisitedAtById);
      const markVisited = useUiStateStore.getState().markThreadVisited;
      for (const [threadId, visitedAt] of Object.entries(incoming)) {
        markVisited(ThreadId.makeUnsafe(threadId), visitedAt);
      }
    } catch {
      // Ignore malformed persisted UI from another window.
    }
  });
}

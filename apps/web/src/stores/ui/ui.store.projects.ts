import { type ProjectId } from "@bigbud/contracts";
import {
  sanitizeHiddenSidebarActions,
  sanitizeSidebarActionOrder,
  sanitizeSidebarPrimaryGroupSize,
} from "../../components/sidebar/Sidebar.actions.logic";

import {
  type PersistedUiState,
  type SyncProjectInput,
  type UiState,
  initialState,
} from "./ui.store.types";
import {
  sanitizePersistedLastActiveThreadId,
  sanitizePersistedThreadChangedFilesExpanded,
  sanitizePersistedThreadLastVisitedAt,
} from "./ui.store.persistence";
import {
  backendScopedKey,
  backendScopedLocalStorage as storage,
} from "../../lib/backendScopedStorage";
import { claimCalmStartup } from "../../lib/calmStartup";
import {
  CALM_SIDEBAR_SECTIONS,
  calmPersistedUiState,
  rememberCalmStartupRevealThread,
} from "./ui.store.calmStartup";

export const PERSISTED_STATE_KEY = "bigbud:ui-state:v1";
const LEGACY_PERSISTED_STATE_KEYS = [
  "t3code:ui-state:v1",
  "t3code:renderer-state:v8",
  "t3code:renderer-state:v7",
  "t3code:renderer-state:v6",
  "t3code:renderer-state:v5",
  "t3code:renderer-state:v4",
  "t3code:renderer-state:v3",
  "codething:renderer-state:v4",
  "codething:renderer-state:v3",
  "codething:renderer-state:v2",
  "codething:renderer-state:v1",
] as const;

const persistedCollapsedProjectCwds = new Set<string>();
const persistedExpandedProjectCwds = new Set<string>();
const persistedProjectOrderCwds: string[] = [];
let persistedProjectStateUsesLegacyShape = false;
/** A calm launch also collapses projects the persisted lists do not mention yet, but only those
 * in the first project sync after the calm read; projects that appear later default as usual. */
let unrememberedProjectsExpanded = true;
const currentProjectCwdById = new Map<ProjectId, string | null>();
let legacyKeysCleanedUp = false;

export function hydratePersistedProjectState(parsed: PersistedUiState): void {
  persistedCollapsedProjectCwds.clear();
  persistedExpandedProjectCwds.clear();
  persistedProjectOrderCwds.length = 0;
  persistedProjectStateUsesLegacyShape = !Array.isArray(parsed.collapsedProjectCwds);
  for (const cwd of parsed.collapsedProjectCwds ?? []) {
    if (typeof cwd === "string" && cwd.length > 0) {
      persistedCollapsedProjectCwds.add(cwd);
    }
  }
  for (const cwd of parsed.expandedProjectCwds ?? []) {
    if (typeof cwd === "string" && cwd.length > 0) {
      persistedExpandedProjectCwds.add(cwd);
    }
  }
  for (const cwd of parsed.projectOrderCwds ?? []) {
    if (typeof cwd === "string" && cwd.length > 0 && !persistedProjectOrderCwds.includes(cwd)) {
      persistedProjectOrderCwds.push(cwd);
    }
  }
}

export function readPersistedState(): UiState {
  if (typeof window === "undefined") {
    return initialState;
  }
  const calm = claimCalmStartup(backendScopedKey(PERSISTED_STATE_KEY));
  unrememberedProjectsExpanded = !calm;
  const fallbackState = calm ? { ...initialState, ...CALM_SIDEBAR_SECTIONS } : initialState;
  try {
    const raw = storage.getItem(PERSISTED_STATE_KEY);
    if (!raw) {
      for (const legacyKey of LEGACY_PERSISTED_STATE_KEYS) {
        const legacyRaw = storage.getItem(legacyKey);
        if (!legacyRaw) {
          continue;
        }
        const legacy = JSON.parse(legacyRaw) as PersistedUiState;
        const projectState = calm ? calmPersistedUiState(legacy) : legacy;
        hydratePersistedProjectState(projectState);
        if (calm) writeCalmStartupState();
        return fallbackState;
      }
      if (calm) writeCalmStartupState();
      return fallbackState;
    }
    const stored = JSON.parse(raw) as PersistedUiState;
    const parsed = calm ? calmPersistedUiState(stored) : stored;
    hydratePersistedProjectState(parsed);
    const lastActiveThreadId = sanitizePersistedLastActiveThreadId(parsed.lastActiveThreadId);
    if (calm) rememberCalmStartupRevealThread(lastActiveThreadId);
    const invalidLastActiveThreadId =
      parsed.lastActiveThreadId !== undefined && lastActiveThreadId === null;
    if (calm || invalidLastActiveThreadId) {
      const repaired = { ...parsed };
      if (invalidLastActiveThreadId) delete repaired.lastActiveThreadId;
      try {
        // A calm launch writes back so later reads in this launch keep the calm state.
        storage.setItem(PERSISTED_STATE_KEY, JSON.stringify(repaired));
      } catch {
        // Hydration remains valid even when best-effort repair cannot be written.
      }
    }
    return {
      ...initialState,
      sidebarActionOrder: sanitizeSidebarActionOrder(parsed.sidebarActionOrder),
      sidebarPrimaryGroupSize: sanitizeSidebarPrimaryGroupSize(
        parsed.sidebarPrimaryGroupSize,
        parsed.sidebarActionOrder,
      ),
      hiddenSidebarActions: sanitizeHiddenSidebarActions(parsed.hiddenSidebarActions),
      chatsExpanded: typeof parsed.chatsExpanded === "boolean" ? parsed.chatsExpanded : true,
      favouritesExpanded:
        typeof parsed.favouritesExpanded === "boolean" ? parsed.favouritesExpanded : true,
      lastActiveThreadId,
      projectsExpanded:
        typeof parsed.projectsExpanded === "boolean" ? parsed.projectsExpanded : true,
      remoteWorkspacesExpanded:
        typeof parsed.remoteWorkspacesExpanded === "boolean"
          ? parsed.remoteWorkspacesExpanded
          : parsed.remoteProjectsExpanded === true,
      threadChangedFilesExpandedById: sanitizePersistedThreadChangedFilesExpanded(
        parsed.threadChangedFilesExpandedById,
      ),
      threadLastVisitedAtById: sanitizePersistedThreadLastVisitedAt(parsed.threadLastVisitedAtById),
    };
  } catch {
    return fallbackState;
  }
}

/** Records a calm launch that had no current-key state, so a reload keeps it calm. Only what
 * hydration used is written; persistState later fills in the rest. */
function writeCalmStartupState(): void {
  try {
    storage.setItem(
      PERSISTED_STATE_KEY,
      JSON.stringify({
        ...CALM_SIDEBAR_SECTIONS,
        collapsedProjectCwds: [...persistedCollapsedProjectCwds],
        expandedProjectCwds: [],
        projectOrderCwds: [...persistedProjectOrderCwds],
      } satisfies PersistedUiState),
    );
  } catch {
    // The calm state still applies to this launch when it cannot be written back.
  }
}

export function persistState(state: UiState): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    const collapsedProjectCwds = Object.entries(state.projectExpandedById)
      .filter(([, expanded]) => !expanded)
      .flatMap(([projectId]) => {
        const cwd = currentProjectCwdById.get(projectId as ProjectId);
        return cwd ? [cwd] : [];
      });
    const expandedProjectCwds = Object.entries(state.projectExpandedById)
      .filter(([, expanded]) => expanded)
      .flatMap(([projectId]) => {
        const cwd = currentProjectCwdById.get(projectId as ProjectId);
        return cwd ? [cwd] : [];
      });
    const projectOrderCwds = state.projectOrder.flatMap((projectId) => {
      const cwd = currentProjectCwdById.get(projectId);
      return cwd ? [cwd] : [];
    });
    const threadChangedFilesExpandedById = Object.fromEntries(
      Object.entries(state.threadChangedFilesExpandedById).flatMap(([threadId, turns]) => {
        const nextTurns = Object.fromEntries(
          Object.entries(turns).filter(([, expanded]) => expanded === true),
        );
        return Object.keys(nextTurns).length > 0 ? [[threadId, nextTurns]] : [];
      }),
    );
    storage.setItem(
      PERSISTED_STATE_KEY,
      JSON.stringify({
        sidebarActionOrder: state.sidebarActionOrder,
        sidebarPrimaryGroupSize: state.sidebarPrimaryGroupSize,
        hiddenSidebarActions: state.hiddenSidebarActions,
        collapsedProjectCwds,
        chatsExpanded: state.chatsExpanded,
        expandedProjectCwds,
        favouritesExpanded: state.favouritesExpanded,
        ...(state.lastActiveThreadId ? { lastActiveThreadId: state.lastActiveThreadId } : {}),
        projectOrderCwds,
        projectsExpanded: state.projectsExpanded,
        remoteWorkspacesExpanded: state.remoteWorkspacesExpanded,
        threadChangedFilesExpandedById,
        threadLastVisitedAtById: state.threadLastVisitedAtById,
      } satisfies PersistedUiState),
    );
    if (!legacyKeysCleanedUp) {
      legacyKeysCleanedUp = true;
      for (const legacyKey of LEGACY_PERSISTED_STATE_KEYS) {
        storage.removeItem(legacyKey);
      }
    }
  } catch {
    // Ignore quota/storage errors to avoid breaking chat UX.
  }
}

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

function projectOrdersEqual(left: readonly ProjectId[], right: readonly ProjectId[]): boolean {
  return (
    left.length === right.length && left.every((projectId, index) => projectId === right[index])
  );
}

export function syncProjects(state: UiState, projects: readonly SyncProjectInput[]): UiState {
  const previousProjectCwdById = new Map(currentProjectCwdById);
  const previousProjectIdByCwd = new Map(
    [...previousProjectCwdById.entries()].flatMap(([projectId, cwd]) =>
      cwd ? ([[cwd, projectId]] as const) : [],
    ),
  );
  currentProjectCwdById.clear();
  for (const project of projects) {
    currentProjectCwdById.set(project.id, project.cwd);
  }
  const cwdMappingChanged =
    previousProjectCwdById.size !== currentProjectCwdById.size ||
    projects.some((project) => previousProjectCwdById.get(project.id) !== project.cwd);

  const nextExpandedById: Record<string, boolean> = {};
  const previousExpandedById = state.projectExpandedById;
  const persistedOrderByCwd = new Map(
    persistedProjectOrderCwds.map((cwd, index) => [cwd, index] as const),
  );
  const mappedProjects = projects.map((project, index) => {
    const previousProjectIdForCwd = project.cwd
      ? previousProjectIdByCwd.get(project.cwd)
      : undefined;
    const expanded =
      previousExpandedById[project.id] ??
      (previousProjectIdForCwd ? previousExpandedById[previousProjectIdForCwd] : undefined) ??
      (() => {
        if (project.cwd && persistedExpandedProjectCwds.has(project.cwd)) {
          return true;
        }
        if (project.cwd && persistedCollapsedProjectCwds.has(project.cwd)) {
          return false;
        }
        if (persistedProjectStateUsesLegacyShape && persistedExpandedProjectCwds.size > 0) {
          return false;
        }
        return unrememberedProjectsExpanded;
      })();
    nextExpandedById[project.id] = expanded;
    return {
      id: project.id,
      cwd: project.cwd,
      incomingIndex: index,
    };
  });

  const nextProjectOrder =
    state.projectOrder.length > 0
      ? (() => {
          const currentProjectIds = new Set(mappedProjects.map((project) => project.id));
          const nextProjectIdByCwd = new Map(
            mappedProjects.flatMap((project) =>
              project.cwd ? ([[project.cwd, project.id]] as const) : [],
            ),
          );
          const usedProjectIds = new Set<ProjectId>();
          const orderedProjectIds: ProjectId[] = [];

          for (const projectId of state.projectOrder) {
            const matchedProjectId =
              (currentProjectIds.has(projectId) ? projectId : undefined) ??
              (() => {
                const previousCwd = previousProjectCwdById.get(projectId);
                return previousCwd ? nextProjectIdByCwd.get(previousCwd) : undefined;
              })();
            if (!matchedProjectId || usedProjectIds.has(matchedProjectId)) {
              continue;
            }
            usedProjectIds.add(matchedProjectId);
            orderedProjectIds.push(matchedProjectId);
          }

          for (const project of mappedProjects) {
            if (usedProjectIds.has(project.id)) {
              continue;
            }
            orderedProjectIds.push(project.id);
          }

          return orderedProjectIds;
        })()
      : mappedProjects
          .map((project) => ({
            id: project.id,
            incomingIndex: project.incomingIndex,
            orderIndex:
              (project.cwd ? persistedOrderByCwd.get(project.cwd) : undefined) ??
              persistedProjectOrderCwds.length + project.incomingIndex,
          }))
          .toSorted((left, right) => {
            const byOrder = left.orderIndex - right.orderIndex;
            if (byOrder !== 0) {
              return byOrder;
            }
            return left.incomingIndex - right.incomingIndex;
          })
          .map((project) => project.id);

  if (projects.length > 0) unrememberedProjectsExpanded = true;
  const currentProjectIds = new Set(mappedProjects.map((project) => project.id));
  const nextSelectedProjectId =
    state.selectedProjectId && currentProjectIds.has(state.selectedProjectId)
      ? state.selectedProjectId
      : null;

  if (
    recordsEqual(state.projectExpandedById, nextExpandedById) &&
    projectOrdersEqual(state.projectOrder, nextProjectOrder) &&
    state.selectedProjectId === nextSelectedProjectId &&
    !cwdMappingChanged
  ) {
    return state;
  }

  return {
    ...state,
    projectExpandedById: nextExpandedById,
    projectOrder: nextProjectOrder,
    selectedProjectId: nextSelectedProjectId,
  };
}

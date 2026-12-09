import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  type ProjectId,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ThreadId,
} from "@bigbud/contracts";
import type { StoreApi } from "zustand";
import type { WorktreeBinding } from "@bigbud/contracts/workspace/worktreeBinding.ts";
import { revokeObjectPreviewUrl } from "./normalization.store";
import {
  type ComposerDraftStoreState,
  type DraftThreadEnvMode,
  type DraftThreadState,
} from "./types.store";

type SetFn = StoreApi<ComposerDraftStoreState>["setState"];
type GetFn = StoreApi<ComposerDraftStoreState>["getState"];

/** Draft-thread lifecycle actions: create, update, and remove per-project thread drafts. */
export function createDraftThreadActions(set: SetFn, get: GetFn) {
  return {
    getDraftThreadByProjectId: (projectId: ProjectId) => {
      if (projectId.length === 0) {
        return null;
      }
      const threadId = get().projectDraftThreadIdByProjectId[projectId];
      if (!threadId) {
        return null;
      }
      const draftThread = get().draftThreadsByThreadId[threadId];
      if (!draftThread || draftThread.projectId !== projectId) {
        return null;
      }
      return {
        threadId,
        ...draftThread,
      };
    },
    getDraftThread: (threadId: ThreadId) => {
      if (threadId.length === 0) {
        return null;
      }
      return get().draftThreadsByThreadId[threadId] ?? null;
    },
    setProjectDraftThreadId: (
      projectId: ProjectId,
      threadId: ThreadId,
      options?: {
        worktreePath?: string | null;
        createdAt?: string;
        runtimeMode?: RuntimeMode;
        interactionMode?: ProviderInteractionMode;
        branch?: string | null;
        envMode?: DraftThreadEnvMode;
      },
    ) => {
      if (projectId.length === 0 || threadId.length === 0) {
        return;
      }
      set((state) => {
        const existingThread = state.draftThreadsByThreadId[threadId];
        const previousThreadIdForProject = state.projectDraftThreadIdByProjectId[projectId];
        const nextWorktreePath =
          options?.worktreePath === undefined
            ? (existingThread?.worktreePath ?? null)
            : (options.worktreePath ?? null);
        const nextDraftThread: DraftThreadState = {
          projectId,
          ...(existingThread?.worktreeBinding &&
          existingThread.worktreePath === nextWorktreePath &&
          existingThread.projectId === projectId
            ? { worktreeBinding: existingThread.worktreeBinding }
            : {}),
          createdAt: options?.createdAt ?? existingThread?.createdAt ?? new Date().toISOString(),
          runtimeMode: options?.runtimeMode ?? existingThread?.runtimeMode ?? DEFAULT_RUNTIME_MODE,
          interactionMode:
            options?.interactionMode ??
            existingThread?.interactionMode ??
            DEFAULT_PROVIDER_INTERACTION_MODE,
          branch:
            options?.branch === undefined
              ? (existingThread?.branch ?? null)
              : (options.branch ?? null),
          worktreePath: nextWorktreePath,
          envMode:
            options?.envMode ??
            (nextWorktreePath ? "worktree" : (existingThread?.envMode ?? "local")),
        };
        const hasSameProjectMapping = previousThreadIdForProject === threadId;
        const hasSameDraftThread =
          existingThread &&
          existingThread.projectId === nextDraftThread.projectId &&
          existingThread.createdAt === nextDraftThread.createdAt &&
          existingThread.runtimeMode === nextDraftThread.runtimeMode &&
          existingThread.interactionMode === nextDraftThread.interactionMode &&
          existingThread.branch === nextDraftThread.branch &&
          existingThread.worktreePath === nextDraftThread.worktreePath &&
          existingThread.worktreeBinding === nextDraftThread.worktreeBinding &&
          existingThread.envMode === nextDraftThread.envMode;
        if (hasSameProjectMapping && hasSameDraftThread) {
          return state;
        }
        const nextProjectDraftThreadIdByProjectId: Record<ProjectId, ThreadId> = {
          ...state.projectDraftThreadIdByProjectId,
          [projectId]: threadId,
        };
        const nextDraftThreadsByThreadId: Record<ThreadId, DraftThreadState> = {
          ...state.draftThreadsByThreadId,
          [threadId]: nextDraftThread,
        };
        let nextDraftsByThreadId = state.draftsByThreadId;
        if (
          previousThreadIdForProject &&
          previousThreadIdForProject !== threadId &&
          !Object.values(nextProjectDraftThreadIdByProjectId).includes(previousThreadIdForProject)
        ) {
          delete nextDraftThreadsByThreadId[previousThreadIdForProject];
          if (state.draftsByThreadId[previousThreadIdForProject] !== undefined) {
            nextDraftsByThreadId = { ...state.draftsByThreadId };
            delete nextDraftsByThreadId[previousThreadIdForProject];
          }
        }
        return {
          draftsByThreadId: nextDraftsByThreadId,
          draftThreadsByThreadId: nextDraftThreadsByThreadId,
          projectDraftThreadIdByProjectId: nextProjectDraftThreadIdByProjectId,
        };
      });
    },
    setDraftThreadContext: (
      threadId: ThreadId,
      options: {
        projectId?: ProjectId;
        createdAt?: string;
        runtimeMode?: RuntimeMode;
        interactionMode?: ProviderInteractionMode;
        branch?: string | null;
        worktreePath?: string | null;
        worktreeBinding?: WorktreeBinding;
        envMode?: DraftThreadEnvMode;
      },
    ) => {
      if (threadId.length === 0) {
        return;
      }
      set((state) => {
        const existing = state.draftThreadsByThreadId[threadId];
        const nextProjectId = options.projectId ?? existing?.projectId;
        if (!nextProjectId || nextProjectId.length === 0) {
          return state;
        }
        const nextWorktreePath =
          options.worktreePath === undefined
            ? (existing?.worktreePath ?? null)
            : (options.worktreePath ?? null);
        const worktreeBinding =
          options.worktreeBinding ??
          (existing?.worktreePath === nextWorktreePath && existing.projectId === nextProjectId
            ? existing.worktreeBinding
            : undefined);
        const nextDraftThread: DraftThreadState = {
          projectId: nextProjectId,
          ...(worktreeBinding ? { worktreeBinding } : {}),
          createdAt:
            options.createdAt === undefined
              ? (existing?.createdAt ?? new Date().toISOString())
              : options.createdAt || existing?.createdAt || new Date().toISOString(),
          runtimeMode: options.runtimeMode ?? existing?.runtimeMode ?? DEFAULT_RUNTIME_MODE,
          interactionMode:
            options.interactionMode ??
            existing?.interactionMode ??
            DEFAULT_PROVIDER_INTERACTION_MODE,
          branch:
            options.branch === undefined ? (existing?.branch ?? null) : (options.branch ?? null),
          worktreePath: nextWorktreePath,
          envMode:
            options.envMode ?? (nextWorktreePath ? "worktree" : (existing?.envMode ?? "local")),
        };
        const isUnchanged =
          existing !== undefined &&
          nextDraftThread.projectId === existing.projectId &&
          nextDraftThread.createdAt === existing.createdAt &&
          nextDraftThread.runtimeMode === existing.runtimeMode &&
          nextDraftThread.interactionMode === existing.interactionMode &&
          nextDraftThread.branch === existing.branch &&
          nextDraftThread.worktreePath === existing.worktreePath &&
          nextDraftThread.worktreeBinding === existing.worktreeBinding &&
          nextDraftThread.envMode === existing.envMode;
        if (isUnchanged) {
          return state;
        }
        const nextProjectDraftThreadIdByProjectId: Record<ProjectId, ThreadId> = {
          ...state.projectDraftThreadIdByProjectId,
        };
        if (existing && existing.projectId !== nextProjectId) {
          if (nextProjectDraftThreadIdByProjectId[existing.projectId] === threadId) {
            delete nextProjectDraftThreadIdByProjectId[existing.projectId];
          }
        }
        return {
          draftThreadsByThreadId: {
            ...state.draftThreadsByThreadId,
            [threadId]: nextDraftThread,
          },
          projectDraftThreadIdByProjectId: nextProjectDraftThreadIdByProjectId,
        };
      });
    },
    clearProjectDraftThreadId: (projectId: ProjectId) => {
      if (projectId.length === 0) {
        return;
      }
      set((state) => {
        const threadId = state.projectDraftThreadIdByProjectId[projectId];
        if (threadId === undefined) {
          return state;
        }
        const { [projectId]: _removed, ...restProjectMappingsRaw } =
          state.projectDraftThreadIdByProjectId;
        const restProjectMappings = restProjectMappingsRaw as Record<ProjectId, ThreadId>;
        const nextDraftThreadsByThreadId: Record<ThreadId, DraftThreadState> = {
          ...state.draftThreadsByThreadId,
        };
        const nextTurnWorkspaceByThreadId = { ...state.nextTurnWorkspaceByThreadId };
        let nextDraftsByThreadId = state.draftsByThreadId;
        if (!Object.values(restProjectMappings).includes(threadId)) {
          delete nextTurnWorkspaceByThreadId[threadId];
          delete nextDraftThreadsByThreadId[threadId];
          if (state.draftsByThreadId[threadId] !== undefined) {
            nextDraftsByThreadId = { ...state.draftsByThreadId };
            delete nextDraftsByThreadId[threadId];
          }
        }
        return {
          draftsByThreadId: nextDraftsByThreadId,
          draftThreadsByThreadId: nextDraftThreadsByThreadId,
          projectDraftThreadIdByProjectId: restProjectMappings,
          nextTurnWorkspaceByThreadId,
        };
      });
    },
    clearProjectDraftThreadById: (projectId: ProjectId, threadId: ThreadId) => {
      if (projectId.length === 0 || threadId.length === 0) {
        return;
      }
      set((state) => {
        if (state.projectDraftThreadIdByProjectId[projectId] !== threadId) {
          return state;
        }
        const { [projectId]: _removed, ...restProjectMappingsRaw } =
          state.projectDraftThreadIdByProjectId;
        const restProjectMappings = restProjectMappingsRaw as Record<ProjectId, ThreadId>;
        const nextDraftThreadsByThreadId: Record<ThreadId, DraftThreadState> = {
          ...state.draftThreadsByThreadId,
        };
        const nextTurnWorkspaceByThreadId = { ...state.nextTurnWorkspaceByThreadId };
        let nextDraftsByThreadId = state.draftsByThreadId;
        if (!Object.values(restProjectMappings).includes(threadId)) {
          delete nextTurnWorkspaceByThreadId[threadId];
          delete nextDraftThreadsByThreadId[threadId];
          if (state.draftsByThreadId[threadId] !== undefined) {
            nextDraftsByThreadId = { ...state.draftsByThreadId };
            delete nextDraftsByThreadId[threadId];
          }
        }
        return {
          draftsByThreadId: nextDraftsByThreadId,
          draftThreadsByThreadId: nextDraftThreadsByThreadId,
          projectDraftThreadIdByProjectId: restProjectMappings,
          nextTurnWorkspaceByThreadId,
        };
      });
    },
    reconcileCanonicalThread: (threadId: ThreadId) => {
      if (threadId.length === 0) {
        return;
      }
      set((state) => {
        const hasDraftThread = state.draftThreadsByThreadId[threadId] !== undefined;
        const hasProjectMapping = Object.values(state.projectDraftThreadIdByProjectId).includes(
          threadId,
        );
        if (!hasDraftThread && !hasProjectMapping) {
          return state;
        }
        const projectDraftThreadIdByProjectId = Object.fromEntries(
          Object.entries(state.projectDraftThreadIdByProjectId).filter(
            ([, draftThreadId]) => draftThreadId !== threadId,
          ),
        ) as Record<ProjectId, ThreadId>;
        const { [threadId]: _removed, ...draftThreadsByThreadId } = state.draftThreadsByThreadId;
        return { draftThreadsByThreadId, projectDraftThreadIdByProjectId };
      });
    },
    replaceCollidingDraftThread: ({
      threadId,
      nextThreadId,
      projectId,
      createdAt,
    }: {
      threadId: ThreadId;
      nextThreadId: ThreadId;
      projectId: ProjectId;
      createdAt: string;
    }) => {
      if (
        threadId.length === 0 ||
        nextThreadId.length === 0 ||
        projectId.length === 0 ||
        threadId === nextThreadId
      ) {
        return;
      }
      set((state) => {
        const existingThread = state.draftThreadsByThreadId[threadId];
        if (!existingThread) {
          return state;
        }
        const projectDraftThreadIdByProjectId = Object.fromEntries(
          Object.entries(state.projectDraftThreadIdByProjectId).filter(
            ([, draftThreadId]) => draftThreadId !== threadId,
          ),
        ) as Record<ProjectId, ThreadId>;
        projectDraftThreadIdByProjectId[projectId] = nextThreadId;
        const { [threadId]: _removedThread, ...draftThreadsByThreadId } =
          state.draftThreadsByThreadId;
        draftThreadsByThreadId[nextThreadId] = {
          ...existingThread,
          projectId,
          createdAt,
        };
        const { [threadId]: composerDraft, ...draftsByThreadId } = state.draftsByThreadId;
        if (composerDraft) {
          draftsByThreadId[nextThreadId] = composerDraft;
        }
        const { [threadId]: nextTurnWorkspace, ...nextTurnWorkspaceByThreadId } =
          state.nextTurnWorkspaceByThreadId;
        if (nextTurnWorkspace) nextTurnWorkspaceByThreadId[nextThreadId] = nextTurnWorkspace;
        return {
          draftsByThreadId,
          draftThreadsByThreadId,
          projectDraftThreadIdByProjectId,
          nextTurnWorkspaceByThreadId,
        };
      });
    },
    clearDraftThread: (threadId: ThreadId) => {
      if (threadId.length === 0) {
        return;
      }
      const existing = get().draftsByThreadId[threadId];
      if (existing) {
        for (const image of existing.images) {
          revokeObjectPreviewUrl(image.previewUrl);
        }
      }
      set((state) => {
        const hasDraftThread = state.draftThreadsByThreadId[threadId] !== undefined;
        const hasProjectMapping = Object.values(state.projectDraftThreadIdByProjectId).includes(
          threadId,
        );
        const hasComposerDraft = state.draftsByThreadId[threadId] !== undefined;
        const hasWorkspaceSelection = state.nextTurnWorkspaceByThreadId[threadId] !== undefined;
        if (!hasDraftThread && !hasProjectMapping && !hasComposerDraft && !hasWorkspaceSelection) {
          return state;
        }
        const nextProjectDraftThreadIdByProjectId = Object.fromEntries(
          Object.entries(state.projectDraftThreadIdByProjectId).filter(
            ([, draftThreadId]) => draftThreadId !== threadId,
          ),
        ) as Record<ProjectId, ThreadId>;
        const { [threadId]: _removedDraftThread, ...restDraftThreadsByThreadId } =
          state.draftThreadsByThreadId;
        const { [threadId]: _removedComposerDraft, ...restDraftsByThreadId } =
          state.draftsByThreadId;
        const { [threadId]: _removedWorkspaceSelection, ...nextTurnWorkspaceByThreadId } =
          state.nextTurnWorkspaceByThreadId;
        return {
          draftsByThreadId: restDraftsByThreadId,
          nextTurnWorkspaceByThreadId,
          draftThreadsByThreadId: restDraftThreadsByThreadId,
          projectDraftThreadIdByProjectId: nextProjectDraftThreadIdByProjectId,
        };
      });
    },
  };
}

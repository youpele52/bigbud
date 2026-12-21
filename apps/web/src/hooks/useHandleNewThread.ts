import {
  BUILT_IN_CHATS_PROJECT_ID,
  DEFAULT_RUNTIME_MODE,
  isBuiltInChatsProject,
  type ProjectId,
  ThreadId,
} from "@bigbud/contracts";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useCallback, useMemo } from "react";
import { useComposerDraftStore } from "../stores/composer";
import { type DraftThreadEnvMode, type DraftThreadState } from "../stores/composer";
import { newThreadId } from "../lib/utils";
import { resolveNewThreadModes } from "../models/provider/providerModeDefaults.models";
import { resolveWorkspaceExecutionTargetId } from "../lib/providerExecutionTargets";
import { orderItemsByPreferredIds } from "../components/sidebar/Sidebar.logic";
import { useRemoteExecutionAccessGate } from "./useRemoteExecutionAccessGate";
import { useStore } from "../stores/main";
import { useThreadById } from "../stores/main";
import { useUiStateStore } from "../stores/ui";
import { readNativeApi } from "../rpc/nativeApi";
import { toastManager } from "../components/ui/toast";
import {
  createOwnershipReplacementThreadId,
  resolveProjectDraftOwnership,
} from "./useHandleNewThread.ownership";
import { registerDraftOwnership } from "../stores/ownership/ownershipLedger";
import {
  initializeOwnershipFromComposer,
  replaceCanonicalOwnershipCollision,
} from "../stores/ownership/ownershipLedger.reconcile";
import {
  activateNewThreadRoute,
  type NewThreadActivationOptions,
} from "./useHandleNewThread.activation";
import { preservePendingSendForNewThread } from "./useHandleNewThread.pendingSend";
import { loadProjectById } from "../lib/projectCatalog";

export function resolveContextualNewThreadOptions(input: {
  activeDraftThread:
    | {
        branch?: string | null;
        worktreePath?: string | null;
        envMode?: DraftThreadEnvMode;
      }
    | null
    | undefined;
  activeThread:
    | {
        branch?: string | null;
        worktreePath?: string | null;
      }
    | null
    | undefined;
}): {
  branch: string | null;
  worktreePath: string | null;
  envMode: DraftThreadEnvMode;
} {
  return {
    branch: input.activeThread?.branch ?? input.activeDraftThread?.branch ?? null,
    worktreePath: input.activeThread?.worktreePath ?? input.activeDraftThread?.worktreePath ?? null,
    envMode:
      input.activeDraftThread?.envMode ?? (input.activeThread?.worktreePath ? "worktree" : "local"),
  };
}

export function resolveNewChatOptions(): {
  branch: null;
  worktreePath: null;
  envMode: "local";
} {
  return {
    branch: null,
    worktreePath: null,
    envMode: "local",
  };
}

export function useHandleNewThread() {
  const projects = useStore((store) => store.projects);
  const projectIds = useMemo(() => projects.map((project) => project.id), [projects]);
  const projectOrder = useUiStateStore((store) => store.projectOrder);
  const navigate = useNavigate();
  const { beginRemoteExecutionTargetAccessCheck } = useRemoteExecutionAccessGate();
  const routeThreadId = useParams({
    strict: false,
    select: (params) => (params.threadId ? ThreadId.make(params.threadId) : null),
  });
  const activeThread = useThreadById(routeThreadId);
  const activeDraftThread = useComposerDraftStore((store) =>
    routeThreadId ? (store.draftThreadsByThreadId[routeThreadId] ?? null) : null,
  );
  const orderedProjects = useMemo(() => {
    return orderItemsByPreferredIds({
      items: projectIds,
      preferredIds: projectOrder,
      getId: (projectId) => projectId,
    });
  }, [projectIds, projectOrder]);

  const handleNewThread = useCallback(
    (
      projectId: ProjectId,
      options?: {
        branch?: string | null;
        worktreePath?: string | null;
        envMode?: DraftThreadEnvMode;
      },
      activation?: NewThreadActivationOptions,
    ): Promise<void> => {
      const shouldActivate = () => activation?.shouldActivate?.() !== false;
      const normalizedOptions = isBuiltInChatsProject(projectId)
        ? resolveNewChatOptions()
        : options;
      const {
        clearProjectDraftThreadId,
        getDraftThread,
        getDraftThreadByProjectId,
        applyStickyState,
        setDraftThreadContext,
        setProjectDraftThreadId,
      } = useComposerDraftStore.getState();
      const getProject = () =>
        useStore.getState().projects.find((projectEntry) => projectEntry.id === projectId);
      const loadedProject = getProject();
      const api = readNativeApi();
      if (!loadedProject && !api) {
        if (shouldActivate()) {
          toastManager.add({
            type: "error",
            title: "Could not start a new thread",
            description: "bigbud is not connected to the server.",
          });
        }
        return Promise.resolve();
      }
      const loadProject = loadedProject
        ? Promise.resolve(loadedProject)
        : loadProjectById({
            api: api!,
            projectId,
            getProject,
            mergeProjectCatalogPage: useStore.getState().mergeProjectCatalogPage,
          });
      const hasBranchOption = normalizedOptions?.branch !== undefined;
      const hasWorktreePathOption = normalizedOptions?.worktreePath !== undefined;
      const hasEnvModeOption = normalizedOptions?.envMode !== undefined;
      const storedDraftThread = getDraftThreadByProjectId(projectId);
      const latestActiveDraftThread: DraftThreadState | null = routeThreadId
        ? getDraftThread(routeThreadId)
        : null;
      const resolveDraftOwnership = async (draft: DraftThreadState & { threadId: ThreadId }) => {
        try {
          const freshThreadId = await preservePendingSendForNewThread(draft);
          if (freshThreadId) {
            if (shouldActivate()) {
              toastManager.add({
                type: "info",
                title: "Opened a separate draft",
                description: "Your earlier draft is saved while its send outcome is checked.",
                actionProps: {
                  children: "View saved draft",
                  onClick: () =>
                    void navigate({ to: "/$threadId", params: { threadId: draft.threadId } }),
                },
              });
            }
            return { status: "replaced" as const, threadId: freshThreadId };
          }
        } catch (error) {
          return {
            status: "unavailable" as const,
            reason: error instanceof Error ? error.message : "Saved draft state is unavailable.",
          };
        }
        return resolveProjectDraftOwnership({
          api: api ?? null,
          draft,
          projectId,
          createThreadId: createOwnershipReplacementThreadId,
          now: () => new Date().toISOString(),
          replaceCollidingDraftThread: async (replacement) => {
            await replaceCanonicalOwnershipCollision({
              ownership: replacement.ownership,
              createThreadId: () => replacement.nextThreadId,
              scope: "main",
            });
          },
        });
      };
      const persistDraftOwnership = async (threadId: ThreadId) => {
        const draft = useComposerDraftStore.getState().getDraftThread(threadId);
        if (!draft) throw new Error("Draft ownership is unavailable.");
        await registerDraftOwnership({ scope: "main", threadId, draft, bindProject: true });
      };
      const showOwnershipUnavailable = (reason: string) => {
        if (!shouldActivate()) return;
        toastManager.add({
          type: "warning",
          title: "Saved draft check needs attention",
          description: `${reason} Your draft is safe; reconnect and try New Thread again.`,
        });
      };
      const ensureProjectRemoteAccess = async () => {
        const project = await loadProject.catch((error: unknown) => {
          if (shouldActivate()) {
            toastManager.add({
              type: "error",
              title: "Could not start a new thread",
              description:
                error instanceof Error ? error.message : "The project could not be loaded.",
            });
          }
          return null;
        });
        if (project === null) {
          return false;
        }
        if (!project) {
          if (shouldActivate()) {
            toastManager.add({
              type: "error",
              title: "Could not start a new thread",
              description: "The project is unavailable.",
            });
          }
          return false;
        }

        if (!shouldActivate()) return false;
        return beginRemoteExecutionTargetAccessCheck({
          executionTargetId: resolveWorkspaceExecutionTargetId(project),
          ...(project.cwd ? { cwd: project.cwd } : {}),
          onVerified: () => handleNewThread(projectId, normalizedOptions, activation),
          resumeOnUnlockOnly: true,
        });
      };
      if (storedDraftThread) {
        return (async () => {
          if (!(await ensureProjectRemoteAccess()) || !shouldActivate()) {
            return;
          }
          await initializeOwnershipFromComposer({ scope: "main" });
          if (!shouldActivate()) return;
          const ownership = await resolveDraftOwnership(storedDraftThread);
          if (!shouldActivate()) return;
          if (ownership.status === "unavailable") {
            showOwnershipUnavailable(ownership.reason);
            return;
          }
          const targetThreadId = ownership.threadId;
          if (hasBranchOption || hasWorktreePathOption || hasEnvModeOption) {
            setDraftThreadContext(targetThreadId, {
              ...(hasBranchOption ? { branch: normalizedOptions?.branch ?? null } : {}),
              ...(hasWorktreePathOption
                ? { worktreePath: normalizedOptions?.worktreePath ?? null }
                : {}),
              ...(hasEnvModeOption ? { envMode: normalizedOptions?.envMode } : {}),
            });
          }
          setProjectDraftThreadId(projectId, targetThreadId);
          await persistDraftOwnership(targetThreadId);
          if (routeThreadId === targetThreadId) {
            return;
          }
          await activateNewThreadRoute({
            activation,
            navigate: () => navigate({ to: "/$threadId", params: { threadId: targetThreadId } }),
          });
        })();
      }

      if (
        latestActiveDraftThread &&
        routeThreadId &&
        latestActiveDraftThread.projectId === projectId &&
        !useStore.getState().threads.find((t) => t.id === routeThreadId)
      ) {
        return (async () => {
          if (!(await ensureProjectRemoteAccess()) || !shouldActivate()) {
            return;
          }
          await initializeOwnershipFromComposer({ scope: "main" });
          if (!shouldActivate()) return;

          const ownership = await resolveDraftOwnership({
            threadId: routeThreadId,
            ...latestActiveDraftThread,
          });
          if (!shouldActivate()) return;
          if (ownership.status === "unavailable") {
            showOwnershipUnavailable(ownership.reason);
            return;
          }
          const targetThreadId = ownership.threadId;

          if (hasBranchOption || hasWorktreePathOption || hasEnvModeOption) {
            setDraftThreadContext(targetThreadId, {
              ...(hasBranchOption ? { branch: normalizedOptions?.branch ?? null } : {}),
              ...(hasWorktreePathOption
                ? { worktreePath: normalizedOptions?.worktreePath ?? null }
                : {}),
              ...(hasEnvModeOption ? { envMode: normalizedOptions?.envMode } : {}),
            });
          }
          setProjectDraftThreadId(projectId, targetThreadId);
          await persistDraftOwnership(targetThreadId);
          if (routeThreadId !== targetThreadId) {
            await activateNewThreadRoute({
              activation,
              navigate: () => navigate({ to: "/$threadId", params: { threadId: targetThreadId } }),
            });
          }
        })();
      }

      const threadId = newThreadId();
      const createdAt = new Date().toISOString();
      return (async () => {
        if (!(await ensureProjectRemoteAccess()) || !shouldActivate()) {
          return;
        }
        await initializeOwnershipFromComposer({ scope: "main" });
        if (!shouldActivate()) return;
        const concurrentlyCreatedDraft = getDraftThreadByProjectId(projectId);
        if (concurrentlyCreatedDraft) {
          const ownership = await resolveDraftOwnership(concurrentlyCreatedDraft);
          if (!shouldActivate()) return;
          if (ownership.status === "unavailable") {
            showOwnershipUnavailable(ownership.reason);
            return;
          }
          setProjectDraftThreadId(projectId, ownership.threadId);
          await persistDraftOwnership(ownership.threadId);
          if (routeThreadId !== ownership.threadId) {
            await activateNewThreadRoute({
              activation,
              navigate: () =>
                navigate({ to: "/$threadId", params: { threadId: ownership.threadId } }),
            });
          }
          return;
        }
        clearProjectDraftThreadId(projectId);
        const defaults = resolveNewThreadModes(
          useComposerDraftStore.getState().stickyActiveProvider,
          threadId,
        );
        setProjectDraftThreadId(projectId, threadId, {
          createdAt,
          branch: normalizedOptions?.branch ?? null,
          worktreePath: normalizedOptions?.worktreePath ?? null,
          envMode: normalizedOptions?.envMode ?? "local",
          runtimeMode: defaults?.runtimeMode ?? DEFAULT_RUNTIME_MODE,
          interactionMode: defaults?.interactionMode ?? "default",
        });
        await persistDraftOwnership(threadId);
        if (!shouldActivate()) return;
        applyStickyState(threadId);

        await activateNewThreadRoute({
          activation,
          navigate: () => navigate({ to: "/$threadId", params: { threadId } }),
        });
      })();
    },
    [beginRemoteExecutionTargetAccessCheck, navigate, routeThreadId],
  );

  return {
    activeDraftThread,
    activeThread,
    defaultProjectId:
      orderedProjects.find((projectId) => isBuiltInChatsProject(projectId)) ??
      orderedProjects[0] ??
      null,
    chatsProjectId: projectIds.find((projectId) => projectId === BUILT_IN_CHATS_PROJECT_ID) ?? null,
    handleNewThread,
    routeThreadId,
  };
}

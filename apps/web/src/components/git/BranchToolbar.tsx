import type { ThreadId } from "@bigbud/contracts";
import { useCallback, type ReactNode } from "react";

import { StatusBanner } from "../common/StatusBanner";
import BranchToolbarProjectMenu from "./BranchToolbarProjectMenu";

import { newCommandId } from "../../lib/utils";
import { dispatchCommandWithOutcomeRecovery } from "../../lib/orchestrationCommandRecovery";
import { readNativeApi } from "../../rpc/nativeApi";
import { useComposerDraftStore } from "../../stores/composer";
import { useStore } from "../../stores/main";
import { preservePendingEnvMode } from "../../lib/threadMaterialization.envMode";
import {
  resolveDraftEnvModeAfterBranchChange,
  resolveEffectiveEnvMode,
} from "./BranchToolbar.logic";
import { BranchToolbarBranchSelector } from "./BranchToolbarBranchSelector";
import { useWorktreeToolbar } from "./useWorktreeToolbar";
import { WorktreeToolbarPicker } from "./WorktreeToolbarPicker";
import { WorktreeToolbarDialog } from "./WorktreeToolbarDialog";
import { BranchToolbarLayout } from "./BranchToolbar.layout";
import { isThreadWorkspaceLocked } from "./BranchToolbar.workspace.logic";
import type { WorktreeBinding } from "@bigbud/contracts/workspace/worktreeBinding.ts";
import { persistWorktreeDraftSelection } from "./WorktreeDraftSelection";
import { WorktreeOperationsDialog } from "./WorktreeOperationsDialog";
import { BranchToolbarPanelLayout, GitPanelRepositoryLabel } from "./BranchToolbar.panel";

interface BranchToolbarProps {
  threadId: ThreadId;
  envLocked?: boolean;
  isGitRepo: boolean;
  panelSync?: ReactNode;
  panelBranchFallback?: ReactNode;
  panelRepository?: ReactNode;
  onCheckoutPullRequestRequest?: (reference: string) => void;
  onComposerFocusRequest?: () => void;
}

function BranchToolbarFrame({ panel, children }: { panel: boolean; children: ReactNode }) {
  return panel ? <>{children}</> : <BranchToolbarLayout>{children}</BranchToolbarLayout>;
}

export default function BranchToolbar({
  threadId,
  envLocked,
  isGitRepo,
  panelSync,
  panelBranchFallback,
  panelRepository,
  onCheckoutPullRequestRequest,
  onComposerFocusRequest,
}: BranchToolbarProps) {
  const threads = useStore((store) => store.threads);
  const projects = useStore((store) => store.projects);
  const draftThread = useComposerDraftStore((store) => store.getDraftThread(threadId));
  const pendingEnvMode = useComposerDraftStore(
    (store) => store.draftsByThreadId[threadId]?.pendingEnvMode,
  );
  const setDraftThreadContext = useComposerDraftStore((store) => store.setDraftThreadContext);

  const serverThread = threads.find((thread) => thread.id === threadId);
  const activeProjectId = serverThread?.projectId ?? draftThread?.projectId ?? null;
  const activeProject = projects.find((project) => project.id === activeProjectId);
  const workspaceTargetId =
    serverThread?.workspaceExecutionTargetId ??
    activeProject?.workspaceExecutionTargetId ??
    activeProject?.executionTargetId;
  const activeThreadId = serverThread?.id ?? (draftThread ? threadId : undefined);
  const activeThreadBranch = serverThread?.branch ?? draftThread?.branch ?? null;
  const activeWorktreePath = serverThread?.worktreePath ?? draftThread?.worktreePath ?? null;
  const desired = useComposerDraftStore((store) => store.nextTurnWorkspaceByThreadId[threadId]);
  const viewed =
    desired?.executionTargetId === (workspaceTargetId ?? "local") ? desired : undefined;
  const branchCwd = viewed?.cwd ?? activeWorktreePath ?? activeProject?.cwd ?? null;
  const viewedPath = viewed
    ? viewed.cwd === activeProject?.cwd
      ? null
      : viewed.cwd
    : activeWorktreePath;
  const hasServerThread = serverThread !== undefined;
  const effectiveEnvMode = resolveEffectiveEnvMode({
    activeWorktreePath,
    hasServerThread: hasServerThread && (serverThread?.messages.length ?? 0) > 0,
    draftThreadEnvMode: draftThread?.envMode ?? pendingEnvMode,
  });
  const resolvedEnvLocked =
    envLocked ??
    Boolean(
      serverThread &&
      (serverThread.messages.length > 0 ||
        (serverThread.session !== null && serverThread.session.status !== "closed")),
    );
  const envModeLocked =
    resolvedEnvLocked || (serverThread !== undefined && activeWorktreePath !== null);
  const workspaceLocked = isThreadWorkspaceLocked(serverThread);

  const setThreadBranch = useCallback(
    async (
      branch: string | null,
      worktreePath: string | null,
      existingCheckout = false,
      binding?: WorktreeBinding,
    ) => {
      if (!activeThreadId) return;
      const api = readNativeApi();
      const latestThread = useStore
        .getState()
        .threads.find((thread) => thread.id === activeThreadId);
      if (
        latestThread &&
        (!hasServerThread ||
          isThreadWorkspaceLocked(
            latestThread,
            !existingCheckout && worktreePath === activeWorktreePath
              ? "checkout-branch"
              : "switch-workspace",
          ) ||
          latestThread.worktreePath !== activeWorktreePath)
      )
        throw new Error(
          "Chat workspace or execution changed while this action was running. Refresh before switching.",
        );
      if (hasServerThread && !api) throw new Error("Server connection is unavailable.");
      const currentDraft = useComposerDraftStore.getState().getDraftThread(activeThreadId);
      if (!hasServerThread && (!currentDraft || currentDraft.worktreePath !== activeWorktreePath))
        throw new Error(
          "Draft workspace changed while this action was running. Select the worktree again.",
        );
      if (hasServerThread && !latestThread) throw new Error("Chat is no longer available.");
      if (api && hasServerThread) {
        if (
          worktreePath !== activeWorktreePath &&
          (!workspaceTargetId || workspaceTargetId === "local")
        ) {
          if (!api.worktrees || !activeProject?.cwd)
            throw new Error("Safe workspace switching is unavailable.");
          const inventory = await api.worktrees.list({
            cwd: activeProject.cwd,
            ...(workspaceTargetId ? { executionTargetId: workspaceTargetId } : {}),
          });
          const destination = inventory.entries.find(
            (entry) => entry.path === (worktreePath ?? inventory.checkoutPath),
          );
          if (!destination?.identity) throw new Error("Worktree identity is unavailable.");
          if (binding && destination.identity !== binding.identity)
            throw new Error("Worktree identity changed while selecting it.");
          await api.worktrees.select({
            cwd: activeProject.cwd,
            threadId: activeThreadId,
            commandId: newCommandId(),
            expectedPath: activeWorktreePath,
            path: destination.path,
            expectedIdentity: destination.identity,
            ...(workspaceTargetId ? { executionTargetId: workspaceTargetId } : {}),
          });
        } else
          await dispatchCommandWithOutcomeRecovery(api, {
            type: "thread.meta.update",
            commandId: newCommandId(),
            threadId: activeThreadId,
            branch,
            worktreePath,
          });
      }
      if (hasServerThread) {
        if (serverThread?.messages.length === 0)
          preservePendingEnvMode(
            activeThreadId,
            existingCheckout
              ? worktreePath
                ? "worktree"
                : "local"
              : resolveDraftEnvModeAfterBranchChange({
                  nextWorktreePath: worktreePath,
                  currentWorktreePath: activeWorktreePath,
                  effectiveEnvMode,
                }),
          );
        return;
      }
      const nextDraftEnvMode = existingCheckout
        ? worktreePath
          ? "worktree"
          : "local"
        : resolveDraftEnvModeAfterBranchChange({
            nextWorktreePath: worktreePath,
            currentWorktreePath: activeWorktreePath,
            effectiveEnvMode,
          });
      const context = {
        branch,
        worktreePath,
        ...(worktreePath && binding ? { worktreeBinding: binding } : {}),
        envMode: nextDraftEnvMode,
      };
      if (existingCheckout && currentDraft) {
        const { worktreeBinding: _previousBinding, ...previous } = currentDraft;
        await persistWorktreeDraftSelection(threadId, currentDraft, { ...previous, ...context });
      } else setDraftThreadContext(threadId, context);
    },
    [
      activeThreadId,
      serverThread?.messages.length,
      activeWorktreePath,
      hasServerThread,
      setDraftThreadContext,
      threadId,
      effectiveEnvMode,
      activeProject?.cwd,
      workspaceTargetId,
    ],
  );

  const worktrees = useWorktreeToolbar({
    selectedPath: viewedPath,
    onView: hasServerThread
      ? (entry, repository) => {
          useComposerDraftStore.getState().setNextTurnWorkspace(threadId, {
            cwd: entry.path,
            branch: entry.branch,
            name: entry.name,
            identity: entry.identity,
            repository,
            executionTargetId: "local",
          });
        }
      : undefined,
    cwd: activeProject?.cwd ?? null,
    ...(workspaceTargetId ? { executionTargetId: workspaceTargetId } : {}),
    disabled: workspaceLocked,
    onSelect: setThreadBranch,
  });

  if (!activeThreadId) {
    return panelSync !== undefined ? (
      <BranchToolbarPanelLayout
        project={panelRepository ?? null}
        worktree={null}
        branch={panelBranchFallback}
        sync={panelSync}
      />
    ) : null;
  }

  const projectControl = activeProject ? (
    <BranchToolbarProjectMenu activeProject={activeProject} activeThreadId={activeThreadId} />
  ) : null;
  const worktreeControl = worktrees.inventory.data ? (
    <WorktreeToolbarPicker
      inventory={worktrees.inventory.data}
      {...(worktrees.inventory.error ? { error: String(worktrees.inventory.error) } : {})}
      selectedPath={
        viewed?.cwd ??
        worktrees.inventory.data.selectedPath ??
        activeWorktreePath ??
        worktrees.inventory.data.checkoutPath ??
        branchCwd
      }
      disabled={workspaceLocked || worktrees.pending}
      switchDisabled={worktrees.pending}
      createDisabled={worktrees.pending}
      onRefresh={() => void worktrees.refresh()}
      onCreate={() => worktrees.setTarget({ kind: "create" })}
      onOperations={() => worktrees.setShowOperations(true)}
      onSelect={worktrees.selectFromMenu}
      onDelete={(entry) => worktrees.setTarget({ kind: "delete", entry })}
    />
  ) : null;
  const branchControl =
    activeProject && isGitRepo ? (
      <BranchToolbarBranchSelector
        activeProjectCwd={activeProject.cwd}
        executionTargetId={workspaceTargetId}
        activeThreadBranch={viewed ? viewed.branch : activeThreadBranch}
        activeWorktreePath={viewedPath}
        branchCwd={branchCwd}
        effectiveEnvMode={effectiveEnvMode}
        envLocked={envModeLocked}
        workspaceLocked={workspaceLocked}
        checkoutLocked={isThreadWorkspaceLocked(serverThread, "checkout-branch")}
        onCreateWorktreeRequest={() => worktrees.setTarget({ kind: "create" })}
        {...(!workspaceTargetId || workspaceTargetId === "local"
          ? { onWorktreeOperationsRequest: () => worktrees.setShowOperations(true) }
          : {})}
        onSetThreadBranch={
          viewed
            ? (branch) => {
                const store = useComposerDraftStore.getState();
                if (store.nextTurnWorkspaceByThreadId[threadId] === viewed)
                  store.setNextTurnWorkspace(threadId, { ...viewed, branch });
              }
            : setThreadBranch
        }
        {...(onCheckoutPullRequestRequest ? { onCheckoutPullRequestRequest } : {})}
        {...(onComposerFocusRequest ? { onComposerFocusRequest } : {})}
      />
    ) : null;

  return (
    <BranchToolbarFrame panel={panelSync !== undefined}>
      {panelSync !== undefined ? (
        <BranchToolbarPanelLayout
          project={
            panelRepository ??
            (activeProject ? <GitPanelRepositoryLabel name={activeProject.name} /> : null)
          }
          worktree={
            worktrees.inventory.data?.linkedCount ? (
              isGitRepo ? (
                worktreeControl
              ) : (
                <div className="h-6" />
              )
            ) : null
          }
          branch={branchControl ?? panelBranchFallback}
          sync={panelSync}
        />
      ) : (
        <>
          <div className="min-w-0 justify-self-start max-w-full">{projectControl}</div>
          <div className="flex min-w-0 justify-center">{worktreeControl}</div>
          <div className="min-w-0 justify-self-end max-w-full">{branchControl}</div>
        </>
      )}
      {worktrees.target && (
        <WorktreeToolbarDialog
          key={`${worktrees.target.kind}:${worktrees.target.entry?.path ?? "new"}`}
          target={worktrees.target}
          baseBranch={activeThreadBranch ?? "HEAD"}
          onClose={() => worktrees.setTarget(null)}
          onSubmit={worktrees.submit}
        />
      )}
      {worktrees.inventory.data?.issues?.length ? (
        <StatusBanner
          dismissalKey={["worktree", threadId, workspaceTargetId, branchCwd, "inventory-issues"]}
          variant="warning"
          className="col-span-3"
          dismissLabel="Dismiss workspace inventory warnings"
          description={
            <ul>
              {worktrees.inventory.data.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          }
        />
      ) : null}
      {panelSync !== undefined &&
        isGitRepo &&
        !activeWorktreePath &&
        !worktrees.inventory.data &&
        worktrees.inventory.error && (
          <StatusBanner
            dismissalKey={[
              "worktree",
              threadId,
              workspaceTargetId,
              branchCwd,
              "inventory-unavailable",
            ]}
            variant="warning"
            dismissLabel="Dismiss worktree inventory warning"
            description="Worktree inventory is unavailable. Git changes and history remain accessible."
          />
        )}
      {activeWorktreePath && worktrees.inventory.error && (
        <StatusBanner
          dismissalKey={[
            "worktree",
            threadId,
            workspaceTargetId,
            activeWorktreePath,
            "inspection-error",
          ]}
          variant="error"
          className="col-span-3"
          dismissLabel="Dismiss workspace inspection error"
          description={
            <>
              Could not inspect the saved workspace. Its path may be missing or unsupported; history
              was not changed. {String(worktrees.inventory.error)}
            </>
          }
        />
      )}
      {worktrees.showOperations && (
        <WorktreeOperationsDialog
          operations={worktrees.operations.data}
          error={worktrees.operations.error}
          onClose={() => worktrees.setShowOperations(false)}
          onRecheck={worktrees.recheckOperation}
        />
      )}
    </BranchToolbarFrame>
  );
}

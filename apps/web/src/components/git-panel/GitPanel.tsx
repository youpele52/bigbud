import type { ThreadId } from "@bigbud/contracts";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { GitBranchIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { isElectron } from "~/config/env";
import { GitPanelStateFrame } from "./GitPanel.loading";
import { WorkspaceKindIcon } from "~/components/project/WorkspaceKindIcon";
import BranchToolbar from "~/components/git/BranchToolbar";
import { BranchToolbarPanelLayout } from "~/components/git/BranchToolbar.panel";
import {
  GitPanelRepositoryPicker,
  repositoryKey,
  type PanelRepository,
} from "./GitPanelRepositoryPicker";
import { useResolvedGitWorkspace } from "~/hooks/useResolvedGitWorkspace";
import { cn } from "~/lib/utils";
import type { Project } from "~/models/types";
import {
  gitCommitDetailsQueryOptions,
  gitListCommitsInfiniteQueryOptions,
  gitStatusQueryOptions,
  gitWorkingTreeDiffQueryOptions,
} from "~/lib/gitReactQuery";
import { useGitPanelViewStore } from "~/stores/git/gitPanelView.store";
import { GitPanelChanges } from "./GitPanelChanges";
import { resolveChangedFilePath } from "./GitPanelChanges.selection.logic";
import { GitPanelHistory } from "./GitPanelHistory";
import { useCommitSelection } from "./GitPanelHistory.selection";
import { GitPanelNotRepository } from "./GitPanelNotRepository";
import { GitPanelSyncControl } from "./GitPanelSyncControl";
import { StatusBanner } from "../common/StatusBanner";
import { ToggleGroup, Toggle } from "../ui/toggle-group";

interface GitPanelProps {
  activeThreadId?: ThreadId | null | undefined;
  visible?: boolean | undefined;
}

const queryErrorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;

export function GitPanelContent({ activeThreadId, visible = true }: GitPanelProps) {
  const { cwd, executionTargetId, project } = useResolvedGitWorkspace(activeThreadId);
  const workspace = cwd
    ? { cwd, executionTargetId, name: project?.name ?? cwd, projectId: project?.id }
    : null;
  return (
    <GitPanelSelection
      key={`${activeThreadId ?? ""}:${workspace ? repositoryKey(workspace) : "none"}`}
      workspace={workspace}
      project={project}
      workspaceTargetId={executionTargetId}
      activeThreadId={activeThreadId}
      visible={visible}
    />
  );
}

function GitPanelSelection({
  workspace,
  project,
  workspaceTargetId,
  activeThreadId,
  visible,
}: GitPanelProps & {
  workspace: PanelRepository | null;
  project: Project | undefined;
  workspaceTargetId: string | undefined;
}) {
  const [selection, setSelection] = useState<PanelRepository | null>(null);
  const selected = selection ?? workspace;
  const currentWorkspace = Boolean(
    selected && workspace && repositoryKey(selected) === repositoryKey(workspace),
  );
  const picker = (
    <GitPanelRepositoryPicker current={selected} workspace={workspace} onSelect={setSelection} />
  );
  const projectContext =
    project &&
    selected &&
    (selected.projectId !== project.id ||
      (selected.executionTargetId ?? "local") !== (workspaceTargetId ?? "local")) ? (
      <div
        className="flex h-6 min-w-0 items-center gap-1.5 text-xs font-medium"
        title={project.name}
      >
        <WorkspaceKindIcon className="size-3" workspaceExecutionTargetId={workspaceTargetId} />
        <span className="truncate">{project.name}</span>
      </div>
    ) : null;
  if (!selected)
    return (
      <div className="p-4 text-sm text-muted-foreground">
        {picker}
        <p>Open a project to inspect git state.</p>
      </div>
    );
  return (
    <GitPanelRepositoryContent
      key={repositoryKey(selected)}
      activeThreadId={currentWorkspace ? activeThreadId : null}
      visible={visible}
      repository={selected}
      picker={picker}
      currentWorkspace={currentWorkspace}
      projectContext={projectContext}
      allowFileDrag={Boolean(
        activeThreadId &&
        workspace &&
        (selected.executionTargetId ?? "local") === (workspace.executionTargetId ?? "local"),
      )}
    />
  );
}

function GitPanelRepositoryContent({
  activeThreadId,
  visible = true,
  repository,
  picker,
  currentWorkspace,
  projectContext,
  allowFileDrag,
}: GitPanelProps & {
  repository: PanelRepository;
  picker: React.ReactNode;
  currentWorkspace: boolean;
  projectContext: React.ReactNode;
  allowFileDrag: boolean;
}) {
  const { cwd, executionTargetId } = repository;
  const activeView = useGitPanelViewStore((state) => state.activeView);
  const setActiveView = useGitPanelViewStore((state) => state.setActiveView);
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const {
    selectedSha: selectedCommitSha,
    detailsSha: detailsCommitSha,
    select: selectCommit,
  } = useCommitSelection();

  const gitStatusQuery = useQuery({
    ...gitStatusQueryOptions(cwd, executionTargetId),
    enabled: visible && cwd !== null,
  });
  const gitStatus = gitStatusQuery.data ?? null;
  const isGitRepo = gitStatus?.isRepo ?? false;
  const gitStatusError = gitStatusQuery.error
    ? queryErrorMessage(gitStatusQuery.error, "The Git status request failed.")
    : null;
  // The Changes tab always previews one real file: the user's pick, else the first changed file,
  // so an unscoped, whole-tree diff is never requested or shown.
  const changedFilePath = resolveChangedFilePath({
    files: gitStatus?.workingTree.files,
    selectedPath: selectedFilePath,
  });

  const workingTreeDiffQuery = useQuery(
    gitWorkingTreeDiffQueryOptions({
      cwd: cwd ?? "",
      ...(executionTargetId ? { executionTargetId } : {}),
      ...(changedFilePath ? { path: changedFilePath } : {}),
      enabled:
        visible &&
        activeView === "changes" &&
        isGitRepo &&
        changedFilePath !== null &&
        gitStatus?.hasWorkingTreeChanges === true,
    }),
  );
  const commitHistoryQuery = useInfiniteQuery(
    gitListCommitsInfiniteQueryOptions({
      cwd,
      executionTargetId,
      limit: 20,
      enabled: visible && activeView === "history" && isGitRepo,
    }),
  );
  const commitHistory = useMemo(
    () => commitHistoryQuery.data?.pages.flatMap((page) => page.commits) ?? [],
    [commitHistoryQuery.data],
  );
  const commitDetailsQuery = useQuery(
    gitCommitDetailsQueryOptions({
      cwd: cwd ?? "",
      // Keyboard navigation settles before fetching; the highlight moves at once.
      commit: detailsCommitSha ?? "",
      ...(executionTargetId ? { executionTargetId } : {}),
      enabled: visible && activeView === "history" && isGitRepo && detailsCommitSha !== null,
    }),
  );

  useEffect(() => {
    setSelectedFilePath(null);
    selectCommit(null);
  }, [cwd, executionTargetId, selectCommit]);

  useEffect(() => {
    // Drop a stale pick; the derived selection falls back to the first changed file.
    const files = gitStatus?.workingTree.files ?? [];
    if (selectedFilePath && !files.some((file) => file.path === selectedFilePath)) {
      setSelectedFilePath(null);
    }
  }, [gitStatus?.workingTree.files, selectedFilePath]);

  useEffect(() => {
    if (commitHistory.length === 0) {
      selectCommit(null);
      return;
    }
    if (selectedCommitSha && commitHistory.some((commit) => commit.sha === selectedCommitSha)) {
      return;
    }
    selectCommit(commitHistory[0]?.sha ?? null);
  }, [commitHistory, selectedCommitSha, selectCommit]);

  if (gitStatusQuery.isLoading && !gitStatusQuery.data) {
    return (
      <GitPanelStateFrame
        activeThreadId={activeThreadId}
        picker={picker}
        projectContext={projectContext}
      />
    );
  }

  if (gitStatusError && !gitStatusQuery.data) {
    return (
      <GitPanelStateFrame
        activeThreadId={activeThreadId}
        picker={picker}
        projectContext={projectContext}
      >
        <div className="space-y-3 p-4 text-sm text-destructive">
          <p>Failed to load Git state: {gitStatusError}</p>
          <GitPanelSyncControl
            activeThreadId={activeThreadId}
            cwd={cwd}
            executionTargetId={executionTargetId}
            gitStatus={null}
            gitStatusError={gitStatusError}
          />
        </div>
      </GitPanelStateFrame>
    );
  }

  if (gitStatus && !isGitRepo) {
    return (
      <GitPanelStateFrame
        activeThreadId={activeThreadId}
        picker={picker}
        projectContext={projectContext}
      >
        <GitPanelNotRepository />
      </GitPanelStateFrame>
    );
  }
  if (!gitStatus) {
    return (
      <GitPanelStateFrame
        activeThreadId={activeThreadId}
        picker={picker}
        projectContext={projectContext}
      />
    );
  }

  const branchLabel = gitStatus.branch ?? "Detached HEAD";
  const branchFallback = (
    <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
      <GitBranchIcon className="size-4 shrink-0" />
      <span className="truncate">{branchLabel}</span>
    </div>
  );
  const syncControl = (
    <GitPanelSyncControl
      activeThreadId={activeThreadId}
      cwd={cwd}
      executionTargetId={executionTargetId}
      gitStatus={gitStatus}
      gitStatusError={gitStatusError}
    />
  );

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--app-shell-pane-fill)]">
      <div className={cn("border-b border-border/60", isElectron && "drag-region")}>
        {activeThreadId ? (
          <BranchToolbar
            threadId={activeThreadId}
            isGitRepo
            panelSync={syncControl}
            panelBranchFallback={branchFallback}
            panelRepository={picker}
          />
        ) : (
          <BranchToolbarPanelLayout
            project={picker}
            projectContext={projectContext}
            worktree={null}
            branch={branchFallback}
            sync={syncControl}
          />
        )}
        <div className="flex min-h-12 items-center border-t border-border/60 px-3 py-2">
          <ToggleGroup
            aria-label="Switch Git panel view"
            className={cn(isElectron && "[-webkit-app-region:no-drag]")}
            variant="toolbar"
            size="xs"
            value={[activeView]}
            onValueChange={(value) => {
              const next = value[0];
              if (next === "changes" || next === "history") {
                setActiveView(next);
              }
            }}
          >
            <Toggle aria-label="Changes" value="changes">
              Changes ({gitStatus.workingTree.files.length})
            </Toggle>
            <Toggle aria-label="History" value="history">
              History
            </Toggle>
          </ToggleGroup>
        </div>
      </div>
      {!currentWorkspace ? (
        <div className="px-3 py-1 text-xs text-muted-foreground">
          Branch and worktree switching are unavailable outside the current chat workspace.
        </div>
      ) : null}
      {gitStatusError ? (
        <StatusBanner
          dismissalKey={["git-panel", executionTargetId, cwd, "status-refresh"]}
          variant="error"
          dismissLabel="Dismiss Git status error"
          description={`Git status refresh failed: ${gitStatusError}`}
        />
      ) : null}
      {activeView === "changes" ? (
        <GitPanelChanges
          allowFileDrag={allowFileDrag}
          diffError={
            workingTreeDiffQuery.error instanceof Error
              ? workingTreeDiffQuery.error.message
              : workingTreeDiffQuery.error
                ? "Failed to load diff."
                : null
          }
          diffPatch={workingTreeDiffQuery.data?.diff ?? ""}
          gitStatus={gitStatus}
          isLoadingDiff={workingTreeDiffQuery.isLoading}
          onSelectFile={setSelectedFilePath}
          selectedFilePath={changedFilePath}
          workspaceRoot={cwd}
          executionTargetId={executionTargetId}
        />
      ) : (
        <GitPanelHistory
          workspaceRoot={cwd}
          executionTargetId={executionTargetId}
          commitDetails={commitDetailsQuery.data?.commit ?? null}
          detailError={
            commitDetailsQuery.error instanceof Error
              ? commitDetailsQuery.error.message
              : commitDetailsQuery.error
                ? "Failed to load commit details."
                : null
          }
          hasMoreHistory={commitHistoryQuery.hasNextPage}
          history={commitHistory}
          historyError={
            commitHistoryQuery.error instanceof Error
              ? commitHistoryQuery.error.message
              : commitHistoryQuery.error
                ? "Failed to load git history."
                : null
          }
          isLoadingDetails={commitDetailsQuery.isLoading}
          isLoadingHistory={commitHistoryQuery.isLoading}
          isLoadingMoreHistory={commitHistoryQuery.isFetchingNextPage}
          onLoadMoreHistory={() => {
            if (!commitHistoryQuery.hasNextPage || commitHistoryQuery.isFetchingNextPage) {
              return Promise.resolve();
            }

            return commitHistoryQuery.fetchNextPage();
          }}
          onSelectCommit={selectCommit}
          selectedCommitSha={selectedCommitSha}
          selectedCommitSummary={
            commitHistory.find((commit) => commit.sha === selectedCommitSha) ?? null
          }
        />
      )}
    </div>
  );
}

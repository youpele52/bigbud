import type { GitStatusResult } from "@bigbud/contracts";
import type { ExecutionTargetId } from "@bigbud/contracts/core/baseSchemas";
import { useEffect, useMemo, useRef, useState } from "react";

import { BigbudLoader } from "~/components/layout/BigbudLoader";
import { cn } from "~/lib/utils";
import { openRootFileInFilesPanel } from "~/stores/files/filesPanel.open";
import { joinWorkspaceEntryPath, writeFilesPanelDragEntry } from "../files/filesPanel.dnd";
import { showGitChangedFileCopyMenu } from "./GitPanel.copy";
import type { GitDiscardRequest } from "./GitPanel.discard.logic";
import { GitPanelDiscardDialog } from "./GitPanelDiscardDialog";
import { GitPatchViewer } from "./GitPatchViewer";
import { GitPanelSplitView } from "./GitPanelSplitView";

interface GitPanelChangesProps {
  allowFileDrag: boolean;
  diffError: string | null;
  diffPatch: string;
  gitStatus: GitStatusResult;
  isLoadingDiff: boolean;
  onSelectFile: (path: string) => void;
  selectedFilePath: string | null;
  workspaceRoot: string;
  executionTargetId?: ExecutionTargetId | undefined;
}

export function GitPanelChanges({
  allowFileDrag,
  diffError,
  diffPatch,
  gitStatus,
  isLoadingDiff,
  onSelectFile,
  selectedFilePath,
  workspaceRoot,
  executionTargetId,
}: GitPanelChangesProps) {
  const canDragFile = allowFileDrag && /^(?:\/|[a-zA-Z]:[\\/]|\\\\)/.test(workspaceRoot);
  const files = gitStatus.workingTree.files;
  const [visibleCount, setVisibleCount] = useState(20);
  const [discardRequest, setDiscardRequest] = useState<GitDiscardRequest | null>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const visibleFiles = useMemo(() => files.slice(0, visibleCount), [files, visibleCount]);

  useEffect(() => {
    setVisibleCount(20);
  }, [files]);

  useEffect(() => {
    const node = loadMoreRef.current;
    if (!node || visibleCount >= files.length) {
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisibleCount((current) => Math.min(current + 20, files.length));
      }
    });

    observer.observe(node);
    return () => observer.disconnect();
  }, [files.length, visibleCount]);

  if (!gitStatus.hasWorkingTreeChanges) {
    return <div className="p-4 text-sm text-muted-foreground">Working tree is clean.</div>;
  }

  return (
    <>
      {discardRequest ? (
        <GitPanelDiscardDialog
          request={discardRequest}
          workspaceRoot={workspaceRoot}
          executionTargetId={executionTargetId}
          onClose={() => setDiscardRequest(null)}
        />
      ) : null}
      <GitPanelSplitView
        resizeAriaLabel="Resize git changes list"
        sidebar={
          <>
            <div>
              {visibleFiles.map((file) => {
                const isSelected = file.path === selectedFilePath;
                const separator = file.path.lastIndexOf("/");
                const name = file.path.slice(separator + 1);
                const directory = separator < 0 ? "" : file.path.slice(0, separator);
                return (
                  <div
                    key={file.path}
                    role="button"
                    tabIndex={0}
                    draggable={canDragFile}
                    title={
                      canDragFile
                        ? undefined
                        : "Dragging requires an absolute repository path and an active chat on the same execution target."
                    }
                    className={cn(
                      "flex w-full flex-col border-b border-l-2 border-border/40 px-3 py-2 text-left transition-colors select-text outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
                      isSelected
                        ? "border-l-primary bg-accent text-accent-foreground"
                        : "border-l-transparent text-foreground hover:bg-accent/40",
                    )}
                    onDragStart={(event) => {
                      if (!canDragFile) {
                        event.preventDefault();
                        return;
                      }
                      event.dataTransfer.effectAllowed = "copy";
                      const absolutePath = joinWorkspaceEntryPath(workspaceRoot, file.path);
                      const name = file.path.split("/").at(-1) ?? file.path;
                      writeFilesPanelDragEntry(event.dataTransfer, {
                        name,
                        path: absolutePath,
                        entryKind: "file",
                      });
                    }}
                    onClick={(event) => {
                      onSelectFile(file.path);
                      if ((event.target as HTMLElement).closest("[data-git-file-path]")) {
                        openRootFileInFilesPanel(
                          workspaceRoot,
                          file.path,
                          executionTargetId ?? "local",
                        );
                      }
                    }}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      void showGitChangedFileCopyMenu({
                        path: file.path,
                        listedPaths: files.map((listed) => listed.path),
                        position: { x: event.clientX, y: event.clientY },
                        onDiscard: setDiscardRequest,
                      });
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onSelectFile(file.path);
                      }
                    }}
                  >
                    <span
                      data-git-file-path
                      className="max-w-full truncate text-sm font-medium underline-offset-2 hover:underline"
                      title={file.path}
                    >
                      {name}
                    </span>
                    {directory ? (
                      <span
                        className="max-w-full truncate text-xs text-muted-foreground"
                        title={directory}
                      >
                        {directory}
                      </span>
                    ) : null}
                  </div>
                );
              })}
              {visibleCount < files.length ? (
                <div ref={loadMoreRef} className="px-3 py-2 text-xs text-muted-foreground">
                  Scroll for more changed files
                </div>
              ) : null}
            </div>
          </>
        }
        main={
          diffError ? (
            <div className="p-4 text-sm text-destructive">{diffError}</div>
          ) : isLoadingDiff ? (
            <BigbudLoader label="Loading diff..." />
          ) : (
            <div className="flex h-full min-h-0 flex-col overflow-hidden">
              <GitPatchViewer
                emptyLabel="No diff available for this file."
                patch={diffPatch}
                workspaceRoot={workspaceRoot}
                executionTargetId={executionTargetId}
              />
            </div>
          )
        }
      />
    </>
  );
}

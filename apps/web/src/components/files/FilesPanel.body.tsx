import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails";
import { LOCAL_EXECUTION_TARGET_ID } from "@bigbud/contracts/core/baseSchemas";
import type { ProjectEntry } from "@bigbud/contracts/workspace/project";
import type { ReactNode } from "react";

import { BigbudLoader } from "~/components/layout/BigbudLoader";
import { WorkspaceRequestStatus } from "../common/WorkspaceRequestStatus";
import { EMPTY_ENTRIES, type DirectoryState } from "./FilesPanel.shared";
import { renderFilesPanelTree, type FilesPanelPendingEntrySlot } from "./FilesPanel.tree";
import { uploadNativeDrop } from "../transfers/nativeUpload";
import { BIGBUD_FILES_PANEL_DRAG_MIME, parseFilesPanelDragEntry } from "./filesPanel.dnd";
import { REMOTE_TO_REMOTE_REFUSAL, workspaceRelativePath } from "../transfers/transferDrop.logic";
import { routeTransferDrop } from "../transfers/transferDrop.logic";
import { downloadRemoteEntryToWorkspace } from "../transfers/fileTransferActions";
import { toastManager } from "../ui/toast";
import type { NativeUploadRefreshTarget } from "./FilesPanel.nativeUploadRefresh";

interface FilesPanelTreeBodyInput {
  readonly showLoading: boolean | undefined;
  readonly remote?: boolean | undefined;
  readonly recovering?: boolean | undefined;
  readonly requestPending?: boolean | undefined;
  readonly onRetryDirectory?: ((path: string) => void) | undefined;
  readonly onNativeUploadStarted?: ((target: NativeUploadRefreshTarget) => void) | undefined;
  readonly error: string | null | undefined;
  readonly sshDetails?: SshErrorDetails | null | undefined;
  readonly executionTargetId?: string | undefined;
  readonly entries: ReadonlyArray<ProjectEntry>;
  readonly pendingEntry?: FilesPanelPendingEntrySlot | null | undefined;
  readonly workspaceRoot: string | null;
  readonly previewPath: string | null;
  readonly resolvedTheme: "light" | "dark";
  readonly expandedDirectories: Readonly<Record<string, boolean>>;
  readonly directoryStateByPath: Readonly<Record<string, DirectoryState>>;
  readonly onToggleDirectory: (entry: ProjectEntry) => void;
  readonly onOpenFile: (entry: ProjectEntry) => void;
  readonly onOpenContextMenu: (input: {
    path: string;
    kind: "file" | "directory";
    x: number;
    y: number;
  }) => void;
}

export function renderFilesPanelTreeBody(input: FilesPanelTreeBodyInput): ReactNode {
  const showLoading =
    input.showLoading && (!input.remote || (input.entries.length === 0 && !input.error));
  return (
    <div
      className="min-h-full space-y-0.5 p-2"
      onDragOver={(event) => {
        if (
          input.workspaceRoot &&
          ((input.remote &&
            input.executionTargetId &&
            event.dataTransfer.types.includes("Files")) ||
            event.dataTransfer.types.includes(BIGBUD_FILES_PANEL_DRAG_MIME))
        ) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }
      }}
      onDrop={(event) => {
        if (!input.workspaceRoot) return;
        if (
          event.dataTransfer.types.includes("Files") &&
          !event.dataTransfer.types.includes(BIGBUD_FILES_PANEL_DRAG_MIME)
        ) {
          const executionTargetId = input.executionTargetId;
          const workspaceRoot = input.workspaceRoot;
          if (!input.remote || !executionTargetId) return;
          event.preventDefault();
          const relativePath = ".";
          void uploadNativeDrop({
            executionTargetId,
            workspaceRoot,
            relativePath,
            files: Array.from(event.dataTransfer.files),
          }).then((transferId) => {
            if (transferId) {
              input.onNativeUploadStarted?.({
                transferId,
                executionTargetId,
                workspaceRoot,
                relativePath,
              });
            }
          });
          return;
        }
        const payload = parseFilesPanelDragEntry(
          event.dataTransfer.getData(BIGBUD_FILES_PANEL_DRAG_MIME),
        );
        if (!payload?.executionTargetId) return;
        const route = routeTransferDrop({
          sourceExecutionTargetId: payload.executionTargetId,
          ...(input.remote && input.executionTargetId
            ? { destinationExecutionTargetId: input.executionTargetId }
            : {}),
          destinationIsLocal: !input.remote,
        });
        if (route === "same-host" || route === "upload") return;
        event.preventDefault();
        if (route === "refuse") {
          toastManager.add({
            type: "warning",
            title: "Remote-to-remote transfer unavailable",
            description: REMOTE_TO_REMOTE_REFUSAL,
          });
          return;
        }
        if (!payload.workspaceRoot) return;
        const sourceRelativePath = workspaceRelativePath(payload.workspaceRoot, payload.path);
        if (sourceRelativePath === null) return;
        void downloadRemoteEntryToWorkspace({
          sourceTargetId: payload.executionTargetId,
          sourceRoot: payload.workspaceRoot,
          sourceRelativePath,
          destinationTargetId: input.remote
            ? (input.executionTargetId ?? LOCAL_EXECUTION_TARGET_ID)
            : LOCAL_EXECUTION_TARGET_ID,
          destinationRoot: input.workspaceRoot,
          destinationRelativePath: "",
        });
      }}
    >
      {showLoading ? (
        <BigbudLoader
          label={input.recovering ? "Reconnecting to workspace…" : "Loading files..."}
        />
      ) : input.error && !input.remote ? (
        <div className="p-3 text-sm text-destructive/80">{input.error}</div>
      ) : (
        <>
          {input.remote && (input.showLoading || input.recovering || input.error) ? (
            <WorkspaceRequestStatus
              error={input.error}
              recovering={input.recovering}
              pending={input.requestPending}
              onRetry={() => input.onRetryDirectory?.("")}
              sshDetails={input.sshDetails}
              executionTargetId={input.executionTargetId}
            />
          ) : null}
          {input.pendingEntry?.parentPath === "" ? input.pendingEntry.render(0) : null}
          {renderFilesPanelTree({
            pendingEntry: input.pendingEntry,
            remote: input.remote,
            executionTargetId: input.executionTargetId,
            onRetryDirectory: input.onRetryDirectory,
            onNativeUploadStarted: input.onNativeUploadStarted,
            entries: input.entries ?? EMPTY_ENTRIES,
            depth: 0,
            workspaceRoot: input.workspaceRoot,
            previewPath: input.previewPath,
            resolvedTheme: input.resolvedTheme,
            expandedDirectories: input.expandedDirectories,
            directoryStateByPath: input.directoryStateByPath,
            onToggleDirectory: input.onToggleDirectory,
            onOpenFile: input.onOpenFile,
            onOpenContextMenu: input.onOpenContextMenu,
          })}
        </>
      )}
    </div>
  );
}

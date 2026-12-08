import { useMemo, type ReactNode } from "react";

import {
  canMoveFileHistory,
  type FileHistory,
  type FileHistoryEntry,
} from "../../stores/files/filesPanel.history";
import type { CodeAnnotationDraft } from "./FilePreview";
import { FilesPanelPreview } from "./FilesPanel.preview";
import {
  FilePreviewHistoryWorkspace,
  FilePreviewRecentFolderWorkspace,
  type FilePreviewRecentFolderWorkspaceValue,
} from "./FilePreviewHistoryButton";
import { FilesPanelLayout } from "./FilesPanel.layout";

export function createFilesPanelRecentFolderWorkspace(
  key: string | null,
  root: string | null,
  executionTargetId: string | undefined,
): FilePreviewRecentFolderWorkspaceValue | null {
  return key && root ? { key, root, executionTargetId } : null;
}

interface FilesPanelPreviewBodyInput {
  readonly workspaceRoot: string | null;
  readonly previewPath: string | null;
  readonly treeBody: ReactNode;
  readonly history: FileHistory;
  readonly historyEntry: FileHistoryEntry | undefined;
  readonly targetLine: number | undefined;
  readonly executionTargetId: string | undefined;
  readonly projectName: string | undefined;
  readonly workspaceKey: string;
  readonly recentFolderWorkspaceKey: string | null;
  readonly contextMenuOpen: boolean;
  readonly visible?: boolean;
  readonly headerActions?: ReactNode;
  readonly revealTreeSignal?: number;
  readonly onNavigateBack: () => void;
  readonly onNavigateForward: () => void;
  readonly onClose: () => void;
  readonly onPreviewLoadError: (error?: unknown) => void;
  readonly onScrollPositionChange: (scrollTop: number) => void;
  readonly onCreateAnnotation: ((annotation: CodeAnnotationDraft) => void) | undefined;
  readonly onSearchMatch: (line: number) => void;
}

function FilesPanelPreviewBody({ input }: { readonly input: FilesPanelPreviewBodyInput }) {
  const recentFolderWorkspace = useMemo(
    () =>
      createFilesPanelRecentFolderWorkspace(
        input.recentFolderWorkspaceKey,
        input.workspaceRoot,
        input.executionTargetId,
      ),
    [input.executionTargetId, input.recentFolderWorkspaceKey, input.workspaceRoot],
  );
  return (
    <FilePreviewRecentFolderWorkspace.Provider value={recentFolderWorkspace}>
      <FilePreviewHistoryWorkspace.Provider value={input.workspaceKey}>
        <FilesPanelLayout
          workspaceKey={input.workspaceKey}
          contextMenuOpen={input.contextMenuOpen}
          visible={input.visible ?? true}
          headerActions={input.headerActions}
          revealTreeSignal={input.revealTreeSignal}
          hasPreview={Boolean(input.workspaceRoot && input.previewPath)}
          treeBody={
            input.workspaceRoot ? (
              input.treeBody
            ) : (
              <div className="p-3 text-sm text-muted-foreground/70">
                Select a project to browse files.
              </div>
            )
          }
          preview={
            input.workspaceRoot && input.previewPath ? (
              <FilesPanelPreview
                cwd={input.workspaceRoot}
                relativePath={input.previewPath}
                targetLine={input.targetLine}
                executionTargetId={input.executionTargetId}
                projectName={input.projectName}
                historyEntry={input.historyEntry}
                canNavigateBack={canMoveFileHistory(input.history, -1)}
                canNavigateForward={canMoveFileHistory(input.history, 1)}
                onNavigateBack={input.onNavigateBack}
                onNavigateForward={input.onNavigateForward}
                onClose={input.onClose}
                onPreviewLoadError={input.onPreviewLoadError}
                onScrollPositionChange={input.onScrollPositionChange}
                onCreateAnnotation={input.onCreateAnnotation}
                onSearchMatch={input.onSearchMatch}
              />
            ) : null
          }
        />
      </FilePreviewHistoryWorkspace.Provider>
    </FilePreviewRecentFolderWorkspace.Provider>
  );
}

export function renderFilesPanelPreviewBody(input: FilesPanelPreviewBodyInput): ReactNode {
  return <FilesPanelPreviewBody input={input} />;
}

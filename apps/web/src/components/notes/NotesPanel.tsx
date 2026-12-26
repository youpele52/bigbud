import type { ThreadId } from "@bigbud/contracts";
import { ArrowLeftIcon } from "lucide-react";
import { memo, useState } from "react";

import { BaseMarkdown } from "~/components/common/BaseMarkdown";
import { MarkdownTextarea } from "../common/MarkdownTextarea";
import { BigbudLoader } from "~/components/layout/BigbudLoader";
import {
  AnnotationComposerPanel,
  formatAnnotationTargetLabel,
} from "~/components/annotations/AnnotationComposerPanel";
import { Button } from "~/components/ui/button";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";

import { NotesPanelList } from "./NotesPanel.list";
import { useNotesPanelState } from "./NotesPanel.logic";

interface NotesPanelProps {
  activeThreadId?: ThreadId | null;
}

export const NotesPanelContent = memo(function NotesPanelContent({
  activeThreadId,
}: NotesPanelProps) {
  const state = useNotesPanelState({ activeThreadId: activeThreadId ?? null });
  const [listCollapsed, setListCollapsed] = useState(false);
  const showCompactDetail = Boolean(
    state.selectedNoteId && state.compactDetailOpen && !state.renamingNoteId,
  );
  const listCollapsedWithNote = listCollapsed && state.selectedNoteId !== null;
  const showDetailError = Boolean(state.error) && (showCompactDetail || listCollapsedWithNote);

  if (state.loading && state.notes.length === 0) {
    return <BigbudLoader label="Loading notes..." />;
  }

  return (
    <div className="@container/notes flex min-h-0 flex-1 overflow-hidden">
      {state.selectedNoteId ? (
        <div
          className={`min-h-0 flex-1 flex-col overflow-hidden ${
            showCompactDetail ? "flex" : "hidden @min-[480px]/notes:flex"
          }`}
        >
          <div className="flex items-center justify-between gap-2 border-b border-border p-2">
            <div className="flex min-w-0 items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Back to notes"
                title="Back to notes"
                className="shrink-0 @min-[250px]/notes:hidden"
                onClick={() => state.setCompactDetailOpen(false)}
              >
                <ArrowLeftIcon className="size-3.5" />
              </Button>
              <div className="truncate text-sm font-medium">
                {state.selectedNote?.title ?? "Notes"}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <ToggleGroup
                aria-label="Switch note editor view"
                variant="toolbar"
                size="xs"
                value={[state.previewMode ? "preview" : "edit"]}
                onValueChange={(value) => {
                  const next = value[0];
                  if (next === "edit") {
                    state.setPreviewMode(false);
                  }
                  if (next === "preview") {
                    state.setPreviewMode(true);
                  }
                }}
              >
                <Toggle aria-label="Edit note" value="edit">
                  Edit
                </Toggle>
                <Toggle aria-label="Preview note" value="preview">
                  Preview
                </Toggle>
              </ToggleGroup>
            </div>
          </div>
          {showDetailError ? (
            <div
              role="alert"
              className={`p-2 text-sm text-destructive ${
                listCollapsedWithNote ? "" : "@min-[480px]/notes:hidden"
              }`}
            >
              {state.error}
            </div>
          ) : null}
          <div
            className="min-h-0 flex-1 overflow-auto p-3"
            onContextMenu={(event) => void state.handleAnnotateSelection(event)}
          >
            {state.previewMode ? (
              <BaseMarkdown
                text={state.selectedContent}
                cwd={state.cwd}
                isStreaming={false}
                preserveLineBreaks
                className="note-markdown"
              />
            ) : (
              <MarkdownTextarea
                textareaRef={state.editorRef}
                onAnnotate={activeThreadId ? state.annotateRange : undefined}
                value={state.selectedContent}
                onChange={(event) => state.setSelectedContent(event.target.value)}
                className="h-full min-h-full !bg-[var(--app-shell-pane-fill)]"
                unstyled={false}
              />
            )}
            {state.annotationRange && activeThreadId ? (
              <div className="sticky bottom-3 mx-auto mt-3">
                <AnnotationComposerPanel
                  targetLabel={formatAnnotationTargetLabel(state.annotationRange)}
                  onCancel={() => state.setAnnotationRange(null)}
                  onSubmit={state.handleCreateAnnotation}
                />
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      <NotesPanelList
        loading={state.loading}
        error={state.error}
        saving={state.saving}
        notes={state.notes}
        selectedNoteId={state.selectedNoteId}
        compactDetailOpen={showCompactDetail}
        collapsed={listCollapsed}
        onCollapsedChange={setListCollapsed}
        projectId={state.projectId}
        resolvedScope={state.resolvedScope}
        renamingNoteId={state.renamingNoteId}
        renamingTitle={state.renamingTitle}
        setRenamingTitle={state.setRenamingTitle}
        onRenamingInputMount={state.onRenamingInputMount}
        hasRenameCommitted={state.hasRenameCommitted}
        markRenameCommitted={state.markRenameCommitted}
        setScope={state.setScope}
        onCreate={state.handleCreate}
        onShowCompactList={() => state.setCompactDetailOpen(false)}
        onSelectNote={(noteId) => {
          state.setSelectedNoteId(noteId);
          state.setCompactDetailOpen(true);
        }}
        onContextMenu={state.handleNoteContextMenu}
        onCommitRename={state.commitRename}
        onCancelRename={state.cancelRename}
      />
    </div>
  );
});

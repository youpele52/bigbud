import { AlertCircleIcon } from "lucide-react";
import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState } from "react";

import { FilePreviewCode } from "./FilePreview.code";
import { FilePreviewHeader } from "./FilePreviewHeader";
import { FilePreviewMarkdownToggle, FilePreviewMarkdownView } from "./FilePreview.markdown";
import { useTheme } from "../../hooks/useTheme";
import { resolveDiffThemeName } from "../../lib/diffRendering";
import {
  buildAbsolutePreviewPath,
  buildFilePreviewBreadcrumb,
  countPreviewLines,
  FILE_PREVIEW_LINE_HEIGHT,
  inferPreviewLanguage,
  isMarkdownFilePath,
  selectPreviewLines,
  shouldShowPreviewLoading,
  shouldSyntaxHighlightPreviewPath,
} from "./FilePreview.logic";
import { useFilePreviewRefresh } from "./useFilePreviewRefresh";
import { usePreviewLoad } from "./usePreviewLoad";
import type {
  CodeAnnotationDraft,
  FilePreviewNavigationProps,
  FilePreviewScrollProps,
} from "./FilePreview.types";
import { useFilePreviewPosition } from "./useFilePreviewPosition";
import { useMarkdownPreviewScroll } from "./useMarkdownPreviewScroll";
import { FilePreviewSearchFocus } from "./FilePreviewSearchFocus";
import { BigbudLoader } from "../layout/BigbudLoader";
import { FilePreviewEditActions } from "./FilePreview.editActions";
import { FilePreviewEditRecovery } from "./FilePreview.editRecovery";
import { FilePreviewEditStatus } from "./FilePreview.editStatus";
import { FilePreviewChangedOnDisk } from "./FilePreview.changedOnDisk";
import { SshErrorDetailsDisclosure } from "../remote/SshErrorDetails";
import { FilePreviewLargeText } from "./FilePreview.largeText";
import {
  isLargeFilePreview,
  LARGE_VIEW_NOTICE,
  previewLoadingLabel,
} from "./FilePreview.largeText.logic";
import { FilePreviewUnreadable } from "./FilePreview.textStatus";
import { extendLineSelection } from "./FilePreview.selection";
import { FilePreviewEncodingMenu } from "./FilePreview.encodingMenu";
import { offersEncodingChoice } from "./FilePreview.encoding.logic";
import { startsFor } from "./FilePreview.largeEdit.logic";
import { FilePreviewLargeEditor, LARGE_EDIT_MIN_CHARS } from "./FilePreview.largeEditor";
import { encodingMenusFor, useFilePreviewEncoding } from "./useFilePreviewEncoding";
import { useFileEditDraft } from "./useFileEditDraft";
import { useRestoreScrollAfterEdit, type EditScrollMark } from "./useFilePreviewEditScroll";
import { useFilePreviewContextMenus } from "./useFilePreviewContextMenus";

const FilePreviewEditor = lazy(() =>
  import("./FilePreview.editor").then((module) => ({ default: module.FilePreviewEditor })),
);

interface FilePreviewProps extends FilePreviewNavigationProps, FilePreviewScrollProps {
  cwd: string;
  relativePath: string;
  /** E4d: `relativePath` is a non-UTF-8 entry's listing escape (opens read only). */
  nameEscaped?: boolean | undefined;
  targetLine?: number | undefined;
  executionTargetId?: string | undefined;
  projectName?: string | undefined;
  onCreateAnnotation?: ((annotation: CodeAnnotationDraft) => void) | undefined;
}

export type { CodeAnnotationDraft } from "./FilePreview.types";

export const FilePreview = memo(function FilePreview({
  cwd,
  relativePath,
  // Every listing escape holds a backslash, which no real path the app opens can (E4a).
  nameEscaped = relativePath.includes("\\"),
  targetLine,
  executionTargetId,
  projectName,
  canNavigateBack,
  canNavigateForward,
  onNavigateBack,
  onNavigateForward,
  onClose,
  initialScrollTop,
  onScrollPositionChange,
  onPreviewLoadError,
  onCreateAnnotation,
  onSearchMatch,
}: FilePreviewProps) {
  const [selectedRange, setSelectedRange] = useState<{
    startLine: number;
    endLine: number;
    renderedRange?: Range;
  } | null>(null);
  const [editing, setEditing] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const editScrollRef = useRef<EditScrollMark>(null);
  const linesContainerRef = useRef<HTMLDivElement>(null);
  const markdownContentRef = useRef<HTMLDivElement>(null);
  const codeContainerRef = useRef<HTMLDivElement>(null);
  const { resolvedTheme } = useTheme();
  const themeName = resolveDiffThemeName(resolvedTheme);
  const encodingHook = useFilePreviewEncoding(
    JSON.stringify([executionTargetId ?? null, cwd, relativePath]),
  );
  const { state, loadPreview, refreshPreview, refreshPreviewOnChange } = usePreviewLoad({
    cwd,
    relativePath,
    executionTargetId,
    encoding: encodingHook.encoding,
    nameEscaped,
    onLoadError: onPreviewLoadError,
  });

  useEffect(() => {
    loadPreview();
  }, [loadPreview]);

  const { changedOnDisk, reload } = useFilePreviewRefresh({
    cwd,
    relativePath,
    executionTargetId,
    refreshPreview: refreshPreviewOnChange,
    sizeBytes: state.sizeBytes,
    readVersion: state.readVersion,
    nameEscaped,
  });

  const isMarkdownFile = useMemo(() => isMarkdownFilePath(relativePath), [relativePath]);
  const { draftKey, draft, eligible, readOnlyReason, readOnlyCopy } = useFileEditDraft({
    cwd,
    relativePath,
    executionTargetId,
    preview: state,
    editing,
    refreshPreview,
  });
  const fileKey = draftKey;
  useEffect(() => setEditing(false), [fileKey]);
  const contents = eligible && draft ? draft.contents : state.contents;
  const ready = (state.loaded && !state.error) || (eligible && draft !== null);
  const large = isLargeFilePreview(contents); // E4b: millions of lines get the bounded view.
  // E4d: drafts past the full editor's reach are edited a line at a time in that view.
  const largeEdit = editing && eligible && draft !== null && contents.length > LARGE_EDIT_MIN_CHARS;
  const totalLines = useMemo(
    () => (large || largeEdit ? startsFor(contents, fileKey).length : countPreviewLines(contents)),
    [contents, fileKey, large, largeEdit],
  );
  const unreadable =
    state.loaded && !draft && state.contents === "" && state.truncated && readOnlyCopy !== null;
  // Why only the start of the file is shown, when the read stopped early.
  const partialNotice =
    readOnlyReason === "tooLarge" || readOnlyReason === "fileChanging" ? readOnlyCopy : null;
  const {
    viewMode: markdownViewMode,
    handleModeChange,
    handleScroll,
    cancelPendingRestore,
  } = useMarkdownPreviewScroll({
    fileKey,
    ready: ready && !editing,
    contents,
    isMarkdownFile,
    scrollContainerRef,
    linesContainerRef,
    markdownContentRef,
    lineHeight: FILE_PREVIEW_LINE_HEIGHT,
    totalLines,
    onScrollPositionChange,
  });

  useEffect(() => setSelectedRange(null), [relativePath]);

  const { claimInitialPosition, handleSearchMatch } = useFilePreviewPosition({
    fileKey,
    contents,
    ready: ready && !editing,
    isMarkdownFile,
    large,
    mode: markdownViewMode,
    totalLines,
    targetLine,
    initialScrollTop,
    scrollContainerRef,
    linesContainerRef,
    markdownContentRef,
    cancelPendingRestore,
    onSearchMatch,
  });

  useRestoreScrollAfterEdit({
    editing,
    fileKey,
    mode: markdownViewMode,
    mark: editScrollRef,
    scrollContainerRef,
  });

  const language = useMemo(() => inferPreviewLanguage(relativePath), [relativePath]);
  const isPlainTextFile = useMemo(
    () => !isMarkdownFile && !shouldSyntaxHighlightPreviewPath(relativePath),
    [isMarkdownFile, relativePath],
  );
  const { breadcrumb, absolutePath } = useMemo(
    () => ({
      breadcrumb: buildFilePreviewBreadcrumb(projectName, cwd, relativePath),
      absolutePath: buildAbsolutePreviewPath(cwd, relativePath),
    }),
    [cwd, projectName, relativePath],
  );
  const selectedText = useMemo(
    () =>
      selectedRange
        ? selectPreviewLines(contents, selectedRange.startLine, selectedRange.endLine)
        : "",
    [contents, selectedRange],
  );

  const selectLine = (lineNumber: number, extend: boolean) =>
    setSelectedRange((current) => extendLineSelection(current, lineNumber, extend));
  const menus = encodingMenusFor(encodingHook, state.textFormat, draft, editing, readOnlyReason);

  const { handlePreviewContextMenu, handleHeaderContextMenu } = useFilePreviewContextMenus({
    contents,
    executionTargetId,
    absolutePath,
    relativePath,
    annotate: Boolean(onCreateAnnotation) && !large,
    markdownPreview: isMarkdownFile && markdownViewMode === "preview",
    markdownContentRef,
    codeContainerRef,
    scrollContainerRef,
    setSelectedRange,
    onReopenWithEncoding: menus.openMenu,
  });

  return (
    <FilePreviewSearchFocus
      className="flex h-full min-h-0 flex-col bg-[var(--app-shell-pane-fill)]"
      contents={contents}
      enabled={ready && !editing}
      path={relativePath}
      onSelectMatch={handleSearchMatch}
    >
      <FilePreviewHeader
        breadcrumb={breadcrumb}
        absolutePath={absolutePath}
        workspaceRoot={cwd}
        executionTargetId={executionTargetId}
        canNavigateBack={canNavigateBack}
        canNavigateForward={canNavigateForward}
        onNavigateBack={onNavigateBack}
        onNavigateForward={onNavigateForward}
        onClose={onClose}
        onContextMenu={handleHeaderContextMenu}
        leadingActions={
          <FilePreviewEditActions
            eligible={eligible}
            draft={draft}
            editing={editing}
            readUnavailable={state.error !== null || state.refreshError !== null}
            onToggle={() => {
              setSelectedRange(null);
              if (!editing)
                editScrollRef.current = {
                  key: fileKey,
                  top: scrollContainerRef.current?.scrollTop ?? 0,
                };
              setEditing((value) => !value);
            }}
          />
        }
        actions={
          <>
            {state.textFormat ? (
              <FilePreviewEncodingMenu format={state.textFormat} {...menus.status} />
            ) : null}
            <FilePreviewEditRecovery
              eligible={eligible}
              draft={draft}
              draftKey={draftKey}
              editing={editing}
              readOnlyCopy={readOnlyCopy}
              onRefresh={refreshPreview}
            />
            {isMarkdownFile && !editing && !large ? (
              <FilePreviewMarkdownToggle
                viewMode={markdownViewMode}
                onViewModeChange={(mode) => {
                  if (mode === markdownViewMode) return;
                  if (ready) claimInitialPosition();
                  setSelectedRange(null);
                  handleModeChange(mode);
                }}
              />
            ) : null}
          </>
        }
      />

      <FilePreviewEditStatus
        draft={draft}
        eligible={eligible}
        readError={state.error ?? state.refreshError}
        readErrorSshDetails={state.errorSshDetails}
        executionTargetId={executionTargetId}
      />
      <FilePreviewChangedOnDisk visible={changedOnDisk} onReload={reload} />
      {shouldShowPreviewLoading(state) && !draft ? (
        <BigbudLoader className="min-h-0 flex-1" label={previewLoadingLabel(state.partsProgress)} />
      ) : state.error && !draft ? (
        <div className="flex gap-2 p-3 text-sm text-destructive/80">
          <AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
          <div className="min-w-0 flex-1">
            <span>{state.error}</span>
            <SshErrorDetailsDisclosure
              details={state.errorSshDetails}
              executionTargetId={executionTargetId}
            />
          </div>
        </div>
      ) : unreadable ? (
        <FilePreviewUnreadable
          message={readOnlyCopy}
          action={
            offersEncodingChoice(readOnlyReason) ? (
              <FilePreviewEncodingMenu variant="button" format={null} {...menus.menu} />
            ) : null
          }
        />
      ) : largeEdit ? (
        <FilePreviewLargeEditor
          key={draftKey}
          fileKey={draftKey}
          contents={contents}
          scrollContainerRef={scrollContainerRef}
          onScroll={handleScroll}
          onContextMenu={handlePreviewContextMenu}
          highlight={isPlainTextFile ? null : { language, themeName }}
        />
      ) : editing && eligible && draft ? (
        <Suspense fallback={<BigbudLoader className="min-h-0 flex-1" label="Loading editor..." />}>
          <FilePreviewEditor
            key={draftKey}
            fileKey={draftKey}
            relativePath={relativePath}
            initialContents={draft.contents}
          />
        </Suspense>
      ) : large ? (
        <FilePreviewLargeText
          contents={contents}
          scrollContainerRef={scrollContainerRef}
          onScroll={handleScroll}
          onContextMenu={handlePreviewContextMenu}
          notice={partialNotice ?? LARGE_VIEW_NOTICE}
          dismissibleNotice={partialNotice === null}
          cacheKey={fileKey}
          highlight={isPlainTextFile ? null : { language, themeName }}
        />
      ) : isMarkdownFile && markdownViewMode === "preview" ? (
        <FilePreviewMarkdownView
          contents={contents}
          cwd={cwd}
          scrollContainerRef={scrollContainerRef}
          contentRef={markdownContentRef}
          selectedRange={selectedRange}
          renderedRange={selectedRange?.renderedRange}
          selectedText={selectedText}
          onContextMenu={handlePreviewContextMenu}
          onCreateAnnotation={onCreateAnnotation}
          onCancelAnnotation={() => setSelectedRange(null)}
          onScroll={handleScroll}
        />
      ) : (
        <FilePreviewCode
          contents={contents}
          language={language}
          themeName={themeName}
          isPlainTextFile={isPlainTextFile}
          truncated={state.truncated}
          truncatedNotice={partialNotice}
          targetLine={targetLine}
          selectedRange={selectedRange}
          selectedText={selectedText}
          scrollContainerRef={scrollContainerRef}
          linesContainerRef={linesContainerRef}
          codeContainerRef={codeContainerRef}
          onScroll={handleScroll}
          onContextMenu={handlePreviewContextMenu}
          onSelectRange={setSelectedRange}
          onSelectLine={selectLine}
          onCreateAnnotation={onCreateAnnotation}
          onCancelAnnotation={() => setSelectedRange(null)}
        />
      )}
    </FilePreviewSearchFocus>
  );
});

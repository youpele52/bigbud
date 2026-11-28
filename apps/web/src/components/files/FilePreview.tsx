import { AlertCircleIcon } from "lucide-react";
import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState } from "react";

import type { AnnotationIntent } from "../../stores/composer";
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
import type { FilePreviewNavigationProps, FilePreviewScrollProps } from "./FilePreview.types";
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
import { isLargeFilePreview } from "./FilePreview.largeText.logic";
import { FilePreviewTextFormat, FilePreviewUnreadable } from "./FilePreview.textStatus";
import { useFileEditDraft } from "./useFileEditDraft";
import { useFilePreviewContextMenus } from "./useFilePreviewContextMenus";

const FilePreviewEditor = lazy(() =>
  import("./FilePreview.editor").then((module) => ({ default: module.FilePreviewEditor })),
);

interface FilePreviewProps extends FilePreviewNavigationProps, FilePreviewScrollProps {
  cwd: string;
  relativePath: string;
  targetLine?: number | undefined;
  executionTargetId?: string | undefined;
  projectName?: string | undefined;
  onCreateAnnotation?: ((annotation: CodeAnnotationDraft) => void) | undefined;
}

export interface CodeAnnotationDraft {
  intent: AnnotationIntent;
  comment: string;
  startLine: number;
  endLine: number;
  text: string;
}

export const FilePreview = memo(function FilePreview({
  cwd,
  relativePath,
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
  const editScrollRef = useRef<{ key: string; top: number } | null>(null);
  const linesContainerRef = useRef<HTMLDivElement>(null);
  const markdownContentRef = useRef<HTMLDivElement>(null);
  const codeContainerRef = useRef<HTMLDivElement>(null);
  const { resolvedTheme } = useTheme();
  const themeName = resolveDiffThemeName(resolvedTheme);
  const { state, loadPreview, refreshPreview, refreshPreviewOnChange } = usePreviewLoad({
    cwd,
    relativePath,
    executionTargetId,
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
  const totalLines = useMemo(() => countPreviewLines(contents), [contents]);
  // E4b: millions of lines get the bounded plain view; nothing at all for a file with no text.
  const large = isLargeFilePreview(contents);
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

  useEffect(() => {
    setSelectedRange(null);
  }, [relativePath]);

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

  useEffect(() => {
    if (editing || editScrollRef.current?.key !== fileKey) return;
    const frame = requestAnimationFrame(() => {
      const prior = editScrollRef.current;
      if (prior?.key === fileKey && scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = prior.top;
        editScrollRef.current = null;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [editing, fileKey, markdownViewMode]);

  const language = useMemo(() => inferPreviewLanguage(relativePath), [relativePath]);
  const isPlainTextFile = useMemo(
    () => !isMarkdownFile && !shouldSyntaxHighlightPreviewPath(relativePath),
    [isMarkdownFile, relativePath],
  );
  const breadcrumb = useMemo(
    () => buildFilePreviewBreadcrumb(projectName, cwd, relativePath),
    [cwd, projectName, relativePath],
  );
  const absolutePath = useMemo(
    () => buildAbsolutePreviewPath(cwd, relativePath),
    [cwd, relativePath],
  );
  const selectedText = useMemo(
    () =>
      selectedRange
        ? selectPreviewLines(contents, selectedRange.startLine, selectedRange.endLine)
        : "",
    [contents, selectedRange],
  );

  const selectLine = (lineNumber: number, extend: boolean) => {
    setSelectedRange((current) => {
      if (!extend || !current) {
        return { startLine: lineNumber, endLine: lineNumber };
      }
      return {
        startLine: Math.min(current.startLine, lineNumber),
        endLine: Math.max(current.endLine, lineNumber),
      };
    });
  };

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
            <FilePreviewTextFormat format={state.textFormat} />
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
      <FilePreviewChangedOnDisk visible={changedOnDisk && !editing} onReload={reload} />
      {shouldShowPreviewLoading(state) && !draft ? (
        <BigbudLoader className="min-h-0 flex-1" label="Loading file preview..." />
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
        <FilePreviewUnreadable message={readOnlyCopy} />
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
          notice={partialNotice ?? "Large file: syntax highlighting and annotations are off."}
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

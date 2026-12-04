import { useMemo } from "react";

import { BaseMarkdown } from "~/components/common/BaseMarkdown";
import { prepareYamlFrontmatterForPreview } from "~/utils/markdown/frontmatter.utils";
import { FilePreviewModeToggle } from "./FilePreview.modeToggle";
import { FilePreviewAnnotationComposer } from "./FilePreview.annotations";
import type { CodeAnnotationDraft } from "./FilePreview";

export type { MarkdownFileViewMode } from "./FilePreview.scroll.logic";

export const FilePreviewMarkdownToggle = FilePreviewModeToggle;

interface FilePreviewMarkdownContentProps {
  contents: string;
  cwd: string;
  contentRef?: React.RefObject<HTMLDivElement | null> | undefined;
  onContextMenu?: (event: React.MouseEvent<HTMLDivElement>) => void;
}

export function FilePreviewMarkdownContent({
  contents,
  cwd,
  contentRef,
  onContextMenu,
}: FilePreviewMarkdownContentProps) {
  const preparation = useMemo(() => prepareYamlFrontmatterForPreview(contents), [contents]);

  return (
    <div ref={contentRef} className="p-3" onContextMenu={onContextMenu}>
      <BaseMarkdown
        text={preparation.text}
        cwd={cwd}
        isStreaming={false}
        className="file-preview-markdown"
        preserveLineBreaks
        sourceLineMap={preparation.renderedLineToSourceLine}
      />
    </div>
  );
}

interface FilePreviewMarkdownViewProps {
  contents: string;
  cwd: string;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  contentRef: React.RefObject<HTMLDivElement | null>;
  selectedRange: { startLine: number; endLine: number } | null;
  renderedRange?: Range | undefined;
  selectedText: string;
  onContextMenu: (event: React.MouseEvent<HTMLDivElement>) => void;
  onCreateAnnotation?: ((annotation: CodeAnnotationDraft) => void) | undefined;
  onCancelAnnotation: () => void;
  onScroll?: ((event: React.UIEvent<HTMLDivElement>) => void) | undefined;
}

export function FilePreviewMarkdownView({
  contents,
  cwd,
  scrollContainerRef,
  contentRef,
  selectedRange,
  renderedRange,
  selectedText,
  onContextMenu,
  onCreateAnnotation,
  onCancelAnnotation,
  onScroll,
}: FilePreviewMarkdownViewProps) {
  return (
    <div
      ref={scrollContainerRef}
      className="relative min-h-0 flex-1 overflow-auto"
      onScroll={onScroll}
    >
      <FilePreviewMarkdownContent
        contents={contents}
        cwd={cwd}
        contentRef={contentRef}
        onContextMenu={onContextMenu}
      />
      {selectedRange && onCreateAnnotation ? (
        <FilePreviewAnnotationComposer
          scrollContainerRef={scrollContainerRef}
          linesContainerRef={contentRef}
          renderedRange={renderedRange}
          selectedRange={selectedRange}
          selectedText={selectedText}
          onCreateAnnotation={onCreateAnnotation}
          onCancel={onCancelAnnotation}
        />
      ) : null}
    </div>
  );
}

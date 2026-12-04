import { useCallback } from "react";

import { selectElementContents, showFilePreviewContextMenu } from "./FilePreview.contextMenu";
import { resolveMarkdownPreviewAnnotationSelection } from "./FilePreview.markdown.selection";

type AnnotationRange = { startLine: number; endLine: number; renderedRange?: Range };

/** 1-based line of a character offset, counting newlines without copying the text. */
function lineAt(contents: string, offset: number): number {
  let line = 1;
  for (let index = contents.indexOf("\n"); index >= 0 && index < offset; ) {
    line += 1;
    index = contents.indexOf("\n", index + 1);
  }
  return line;
}

interface FilePreviewContextMenusInput {
  readonly contents: string;
  readonly executionTargetId: string | undefined;
  readonly absolutePath: string;
  readonly relativePath: string;
  /** Annotations are off (large previews) or unsupported. */
  readonly annotate: boolean;
  readonly markdownPreview: boolean;
  readonly markdownContentRef: React.RefObject<HTMLDivElement | null>;
  readonly codeContainerRef: React.RefObject<HTMLDivElement | null>;
  readonly scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  readonly setSelectedRange: (range: AnnotationRange) => void;
  /** Opens the encoding choices; undefined when no text was decoded. */
  readonly onReopenWithEncoding?: ((at: { x: number; y: number }) => void) | undefined;
}

/** The preview body's and header's context menus. */
export function useFilePreviewContextMenus(input: FilePreviewContextMenusInput) {
  const {
    contents,
    executionTargetId,
    absolutePath,
    relativePath,
    annotate,
    markdownPreview,
    markdownContentRef,
    codeContainerRef,
    scrollContainerRef,
    setSelectedRange,
    onReopenWithEncoding,
  } = input;

  const handlePreviewContextMenu = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      const selectedText = window.getSelection()?.toString().trim() ?? "";
      let annotationRange: AnnotationRange | null = null;

      if (annotate && selectedText.length >= 2 && contents) {
        if (markdownPreview) {
          annotationRange = resolveMarkdownPreviewAnnotationSelection(
            window.getSelection(),
            markdownContentRef.current,
          );
        } else {
          const startIndex = contents.indexOf(selectedText);
          if (startIndex !== -1) {
            annotationRange = {
              startLine: lineAt(contents, startIndex),
              endLine: lineAt(contents, startIndex + selectedText.length),
            };
          }
        }
      }

      event.preventDefault();
      event.stopPropagation();

      void showFilePreviewContextMenu({
        position: { x: event.clientX, y: event.clientY },
        executionTargetId,
        absolutePath,
        relativePath,
        selectedText,
        canSelectAll: true,
        onSelectAll: () => {
          selectElementContents(codeContainerRef.current ?? scrollContainerRef.current);
        },
        onAnnotateSelection:
          annotationRange === null
            ? undefined
            : () => {
                setSelectedRange(annotationRange);
              },
        onReopenWithEncoding,
      });
    },
    [
      absolutePath,
      annotate,
      codeContainerRef,
      contents,
      executionTargetId,
      markdownContentRef,
      markdownPreview,
      onReopenWithEncoding,
      relativePath,
      scrollContainerRef,
      setSelectedRange,
    ],
  );

  const handleHeaderContextMenu = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();

      void showFilePreviewContextMenu({
        position: { x: event.clientX, y: event.clientY },
        executionTargetId,
        absolutePath,
        relativePath,
        selectedText: "",
        canSelectAll: false,
        onReopenWithEncoding,
      });
    },
    [absolutePath, executionTargetId, onReopenWithEncoding, relativePath],
  );

  return { handlePreviewContextMenu, handleHeaderContextMenu };
}

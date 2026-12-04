import { useEffect } from "react";

import type { DiffThemeName } from "../../lib/diffRendering";
import { changeFileEditDraft, trackFileEditSession } from "./fileEditDrafts";
import { FilePreviewLargeText } from "./FilePreview.largeText";

/**
 * Above this many characters a draft is edited in the windowed large view, a line at a time
 * (E4d). The full editor re-renders and re-reads its whole document on every keystroke: about
 * 2 s per key at 1 MiB and 10-20 s at 5-10 MiB (measured, headless Chromium), and a 50 MiB file
 * never finished mounting.
 */
export const LARGE_EDIT_MIN_CHARS = 256 * 1024;

export const LARGE_EDIT_NOTICE =
  "Large file: click a line to edit it (Enter for the next line, Shift+Enter for a line break, Escape to cancel). Colours cover the lines on screen.";

interface FilePreviewLargeEditorProps {
  readonly fileKey: string;
  readonly contents: string;
  readonly scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  readonly onScroll: (event: React.UIEvent<HTMLDivElement>) => void;
  readonly onContextMenu: (event: React.MouseEvent<HTMLElement>) => void;
  readonly highlight: { readonly language: string; readonly themeName: DiffThemeName } | null;
}

/** The large view as an editor: each finished line edit updates the draft (autosaved). */
export function FilePreviewLargeEditor({
  fileKey,
  contents,
  scrollContainerRef,
  onScroll,
  onContextMenu,
  highlight,
}: FilePreviewLargeEditorProps) {
  useEffect(() => trackFileEditSession(fileKey), [fileKey]);
  return (
    <FilePreviewLargeText
      contents={contents}
      scrollContainerRef={scrollContainerRef}
      onScroll={onScroll}
      onContextMenu={onContextMenu}
      notice={LARGE_EDIT_NOTICE}
      dismissibleNotice
      cacheKey={fileKey}
      highlight={highlight}
      onChange={(next) => changeFileEditDraft(fileKey, next)}
    />
  );
}

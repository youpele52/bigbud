import { useEffect, useMemo, useState } from "react";

import { FILE_PREVIEW_LINE_HEIGHT } from "./FilePreview.logic";
import { clipLargeLine, largeTextScale, lineStarts } from "./FilePreview.largeText.logic";

const OVERSCAN_LINES = 40;

interface FilePreviewLargeTextProps {
  readonly contents: string;
  readonly scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  readonly onScroll: (event: React.UIEvent<HTMLDivElement>) => void;
  readonly onContextMenu: (event: React.MouseEvent<HTMLElement>) => void;
  readonly notice: string;
}

/** A read-only, windowed plain-text view for very large previews. */
export function FilePreviewLargeText({
  contents,
  scrollContainerRef,
  onScroll,
  onContextMenu,
  notice,
}: FilePreviewLargeTextProps) {
  const starts = useMemo(() => lineStarts(contents), [contents]);
  const [view, setView] = useState({ top: 0, height: 800 });
  const lineCount = starts.length;
  const { height, scale } = largeTextScale(lineCount, view.height);
  const virtualTop = view.top * scale;
  const firstVisible = Math.floor(virtualTop / FILE_PREVIEW_LINE_HEIGHT);
  const first = Math.max(0, firstVisible - OVERSCAN_LINES);
  const last = Math.min(
    lineCount,
    firstVisible + Math.ceil(view.height / FILE_PREVIEW_LINE_HEIGHT) + OVERSCAN_LINES,
  );
  // The first visible line sits where it would in the full-height document.
  const blockTop =
    view.top -
    (virtualTop % FILE_PREVIEW_LINE_HEIGHT) -
    (firstVisible - first) * FILE_PREVIEW_LINE_HEIGHT;

  useEffect(() => {
    const element = scrollContainerRef.current;
    if (!element) return;
    const measure = () => setView({ top: element.scrollTop, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [scrollContainerRef]);

  const rows = [];
  for (let line = first; line < last; line += 1) {
    const start = starts[line]!;
    const end = line + 1 < lineCount ? starts[line + 1]! - 1 : contents.length;
    const { text, hidden } = clipLargeLine(contents, start, end);
    rows.push(
      <div key={line} className="flex" style={{ height: FILE_PREVIEW_LINE_HEIGHT }}>
        <span className="w-14 shrink-0 select-none pr-2 text-right text-muted-foreground/60">
          {line + 1}
        </span>
        <span className="whitespace-pre px-3">
          {text}
          {hidden > 0 ? (
            <span className="select-none pl-2 text-muted-foreground/70" data-line-truncated>
              … line truncated ({hidden.toLocaleString()} more characters)
            </span>
          ) : null}
        </span>
      </div>,
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-border bg-muted/35 px-3 py-1 text-xs text-muted-foreground">
        {notice}
      </div>
      <div
        ref={scrollContainerRef}
        className="relative min-h-0 flex-1 overflow-auto"
        data-file-preview-large
        onContextMenu={onContextMenu}
        onScroll={(event) => {
          setView({ top: event.currentTarget.scrollTop, height: event.currentTarget.clientHeight });
          onScroll(event);
        }}
      >
        <div style={{ height }} />
        <div
          className="absolute left-0 w-max min-w-full font-mono text-xs leading-5 text-foreground/85"
          style={{ top: Math.max(0, blockTop) }}
        >
          {rows}
        </div>
      </div>
    </div>
  );
}

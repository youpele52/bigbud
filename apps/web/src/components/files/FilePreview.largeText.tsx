import { useEffect, useRef, useState } from "react";

import { Button } from "../ui/button";

import { resolveDiffThemeName, type DiffThemeName } from "../../lib/diffRendering";
import { FILE_PREVIEW_LINE_HEIGHT } from "./FilePreview.logic";
import {
  clipLargeLine,
  largeTextScale,
  LARGE_TEXT_LINE_MAX_CHARS,
} from "./FilePreview.largeText.logic";
import {
  forgetStarts,
  lineBounds,
  rememberStarts,
  replaceLines,
  startsFor,
} from "./FilePreview.largeEdit.logic";
import { useWindowHighlight } from "./FilePreview.largeText.highlight";
import { LargeTextLineEditor, LargeTextRow, type LineEditExit } from "./FilePreview.largeText.row";

const OVERSCAN_LINES = 40;
/** Notices dismissed this session (shown once, E4d). */
const dismissedNotices = new Set<string>();

interface FilePreviewLargeTextProps {
  readonly contents: string;
  readonly scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  readonly onScroll: (event: React.UIEvent<HTMLDivElement>) => void;
  readonly onContextMenu: (event: React.MouseEvent<HTMLElement>) => void;
  readonly notice: string;
  /** E4d: a general notice is shown once; dismissing it hides it for the rest of the session. */
  readonly dismissibleNotice?: boolean;
  /** E4d: colour the visible window in this language (null: plain text). */
  readonly highlight?: { readonly language: string; readonly themeName: DiffThemeName } | null;
  /** E4d: lines can be edited one at a time; every finished line edit reports the new text. */
  readonly onChange?: ((contents: string) => void) | undefined;
  /** The file this view shows: its line starts are cached under it (E4d). */
  readonly cacheKey?: string;
}

interface EditingLine {
  readonly line: number;
  readonly caret?: number;
}

/**
 * A windowed view for very large previews: only the visible lines are in the DOM, coloured a
 * window at a time (E4d), and editable a line at a time when `onChange` is given.
 */
export function FilePreviewLargeText({
  contents,
  scrollContainerRef,
  onScroll,
  onContextMenu,
  notice,
  highlight = null,
  onChange,
  dismissibleNotice = false,
  cacheKey = "",
}: FilePreviewLargeTextProps) {
  useEffect(() => () => forgetStarts(cacheKey), [cacheKey]);
  const [noticeHidden, setNoticeHidden] = useState(
    () => dismissibleNotice && dismissedNotices.has(notice),
  );
  const starts = startsFor(contents, cacheKey);
  const [view, setView] = useState({ top: 0, height: 800 });
  const [editing, setEditing] = useState<EditingLine | null>(null);
  const latest = useRef({ contents, starts });
  latest.current = { contents, starts };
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
  const tokens = useWindowHighlight({
    contents,
    starts,
    first,
    last,
    language: highlight?.language ?? "text",
    themeName: highlight?.themeName ?? resolveDiffThemeName("light"),
    enabled: highlight !== null,
  });

  useEffect(() => {
    const element = scrollContainerRef.current;
    if (!element) return;
    const measure = () => setView({ top: element.scrollTop, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [scrollContainerRef]);

  const finishEdit = (line: number, value: string, exit: LineEditExit) => {
    const current = latest.current;
    if (!onChange || line >= current.starts.length) return setEditing(null);
    const { start, end } = lineBounds(current.contents, current.starts, line);
    const original = current.contents.slice(start, end);
    const cr = original.endsWith("\r") ? "\r" : "";
    const typed = value.split("\n").join(`${cr}\n`) + cr;
    const apply = (from: number, to: number, text: string) => {
      const next = replaceLines(current.contents, current.starts, from, to, text);
      rememberStarts(next.contents, next.starts, cacheKey);
      latest.current = next;
      onChange(next.contents);
    };
    if (exit === "cancel") return setEditing(null);
    if (exit === "joinPrevious" && line > 0) {
      const previous = lineBounds(current.contents, current.starts, line - 1);
      const head = current.contents.slice(previous.start, previous.end).replace(/\r$/, "");
      apply(line - 1, line + 1, head + typed);
      return setEditing({ line: line - 1, caret: head.length });
    }
    if (exit === "joinNext" && line + 1 < current.starts.length) {
      const next = lineBounds(current.contents, current.starts, line + 1);
      apply(
        line,
        line + 2,
        typed.slice(0, typed.length - cr.length) + current.contents.slice(next.start, next.end),
      );
      return setEditing({ line, caret: value.length });
    }
    if (typed !== original) apply(line, line + 1, typed);
    const added = value.split("\n").length - 1;
    if (exit === "next")
      return setEditing({ line: Math.min(line + 1 + added, latest.current.starts.length - 1) });
    if (exit === "previous") return setEditing({ line: Math.max(0, line - 1) });
    setEditing(null);
  };

  const rows = [];
  for (let line = first; line < last; line += 1) {
    const { start, end } = lineBounds(contents, starts, line);
    if (editing?.line === line && onChange && end - start <= LARGE_TEXT_LINE_MAX_CHARS) {
      rows.push(
        <LargeTextLineEditor
          key={`edit:${line}`}
          line={line}
          caret={editing.caret}
          initial={contents.slice(start, end).replace(/\r$/, "")}
          onExit={(value, exit) => finishEdit(line, value, exit)}
        />,
      );
      continue;
    }
    const { text, hidden } = clipLargeLine(contents, start, end);
    rows.push(
      <LargeTextRow
        key={line}
        line={line}
        text={text}
        hidden={hidden}
        tokens={tokens.get(line)}
        editable={onChange !== undefined && hidden === 0}
        onStartEdit={(target) => setEditing({ line: target })}
      />,
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {noticeHidden ? null : (
        <div className="flex items-center gap-2 border-b border-border bg-muted/35 px-3 py-1 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1">{notice}</span>
          {dismissibleNotice ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                dismissedNotices.add(notice);
                setNoticeHidden(true);
              }}
            >
              Got it
            </Button>
          ) : null}
        </div>
      )}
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

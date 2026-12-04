import { useEffect, useRef } from "react";

import { FILE_PREVIEW_LINE_HEIGHT } from "./FilePreview.logic";
import type { LineTokens } from "./FilePreview.largeText.highlight";

/** Where the caret was when a key moved editing to another line. */
export type LineEditExit = "commit" | "next" | "previous" | "cancel" | "joinPrevious" | "joinNext";

interface LargeTextRowProps {
  readonly line: number;
  readonly text: string;
  readonly hidden: number;
  readonly tokens: LineTokens | undefined;
  readonly editable: boolean;
  readonly onStartEdit: (line: number) => void;
}

/** One line of the large view: plain or windowed-highlighted text, cut at the row cap. */
export function LargeTextRow({
  line,
  text,
  hidden,
  tokens,
  editable,
  onStartEdit,
}: LargeTextRowProps) {
  return (
    <div className="flex" style={{ height: FILE_PREVIEW_LINE_HEIGHT }}>
      <span className="w-14 shrink-0 select-none pr-2 text-right text-muted-foreground/60">
        {line + 1}
      </span>
      <span
        className={
          editable ? "min-w-0 flex-1 cursor-text whitespace-pre px-3" : "whitespace-pre px-3"
        }
        data-large-line={line + 1}
        onClick={editable ? () => onStartEdit(line) : undefined}
      >
        {tokens && hidden === 0
          ? tokens.map((token) => (
              <span key={token.offset} style={token.color ? { color: token.color } : undefined}>
                {token.content}
              </span>
            ))
          : text}
        {hidden > 0 ? (
          <span className="select-none pl-2 text-muted-foreground/70" data-line-truncated>
            … line truncated ({hidden.toLocaleString()} more characters)
          </span>
        ) : null}
      </span>
    </div>
  );
}

/** Which keys leave the line editor, and how. */
function keyExit(event: React.KeyboardEvent<HTMLTextAreaElement>): LineEditExit | null {
  const { selectionStart: start, selectionEnd: end, value } = event.currentTarget;
  const collapsed = start === end;
  if (event.key === "Escape") return "cancel";
  if (event.key === "Enter" && !event.shiftKey) return "next";
  if (event.key === "ArrowUp" && collapsed && !value.slice(0, start).includes("\n"))
    return "previous";
  if (event.key === "ArrowDown" && collapsed && !value.slice(end).includes("\n")) return "next";
  if (event.key === "Backspace" && collapsed && start === 0) return "joinPrevious";
  if (event.key === "Delete" && collapsed && end === value.length) return "joinNext";
  return null;
}

/**
 * Home and End move within the edited line; at the line's edge Chromium would otherwise pass
 * the key on and scroll the whole view to the file's start or end, unmounting the editor.
 */
function keepCaretKey(event: React.KeyboardEvent<HTMLTextAreaElement>): boolean {
  if (event.key !== "Home" && event.key !== "End") return false;
  if (event.ctrlKey || event.metaKey) return false;
  const element = event.currentTarget;
  const { selectionStart, selectionEnd, value } = element;
  const caret = event.key === "Home" ? selectionStart : selectionEnd;
  const target =
    event.key === "Home"
      ? value.lastIndexOf("\n", caret - 1) + 1
      : value.indexOf("\n", caret) < 0
        ? value.length
        : value.indexOf("\n", caret);
  event.preventDefault();
  if (event.shiftKey) {
    const anchor = event.key === "Home" ? selectionEnd : selectionStart;
    element.setSelectionRange(Math.min(anchor, target), Math.max(anchor, target));
  } else element.setSelectionRange(target, target);
  return true;
}

interface LargeTextLineEditorProps {
  readonly line: number;
  readonly initial: string;
  /** Where the caret starts (default: the end). */
  readonly caret?: number | undefined;
  readonly onExit: (value: string, exit: LineEditExit) => void;
}

/**
 * E4d: the line being edited in a large file. Enter saves the line and edits the next one,
 * Shift+Enter adds a line break, Escape cancels, the arrows leave at the first or last row,
 * Backspace at the start joins the previous line and Delete at the end joins the next one.
 */
export function LargeTextLineEditor({ line, initial, caret, onExit }: LargeTextLineEditorProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const exited = useRef(false);
  const value = useRef(initial);
  const exitRef = useRef(onExit);
  exitRef.current = onExit;
  const leave = (exit: LineEditExit) => {
    if (exited.current) return;
    exited.current = true;
    exitRef.current(value.current, exit);
  };
  const leaveRef = useRef(leave);
  leaveRef.current = leave;
  useEffect(() => {
    const element = ref.current;
    if (element) {
      element.focus();
      const at = Math.min(caret ?? element.value.length, element.value.length);
      element.setSelectionRange(at, at);
    }
    // Scrolled out of the window: the line is kept, never lost.
    return () => leaveRef.current("commit");
    // Mount only: the caret applies when editing starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const rows = Math.max(1, initial.split("\n").length);
  return (
    <div className="flex" style={{ minHeight: FILE_PREVIEW_LINE_HEIGHT }}>
      <span className="w-14 shrink-0 select-none pr-2 text-right text-foreground">{line + 1}</span>
      <textarea
        ref={ref}
        aria-label={`Edit line ${line + 1}`}
        className="min-w-0 flex-1 resize-none bg-info/10 px-3 font-mono text-xs leading-5 whitespace-pre outline-none"
        defaultValue={initial}
        rows={rows}
        spellCheck={false}
        wrap="off"
        onInput={(event) => {
          const element = event.currentTarget;
          value.current = element.value;
          element.rows = Math.max(1, element.value.split("\n").length);
        }}
        onBlur={() => leave("commit")}
        onKeyDown={(event) => {
          if (keepCaretKey(event)) return;
          const exit = keyExit(event);
          if (!exit) return;
          event.preventDefault();
          leave(exit);
        }}
      />
    </div>
  );
}

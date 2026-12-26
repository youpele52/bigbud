import type { Editor } from "@pierre/diffs-edit/edit";

import type { MarkdownSelection } from "../../lib/markdownEditors";
import type { MarkdownTextChange } from "../../logic/markdown/textEdits.logic";

export type FileEditor = Editor<"file", undefined, undefined>;

const BYTE_ORDER_MARK = "\uFEFF";
const LINE_BREAK_PATTERN = /\r\n|\r|\n/g;

interface Position {
  readonly line: number;
  readonly character: number;
}

/** The file's text as Markdown helpers expect it: `\n` line breaks and no byte order mark. */
function readSource(editor: FileEditor) {
  const raw = editor.getText();
  const markLength = raw.startsWith(BYTE_ORDER_MARK) ? BYTE_ORDER_MARK.length : 0;
  return {
    text: raw.slice(markLength).replace(LINE_BREAK_PATTERN, "\n"),
    markLength,
    lineBreak: raw.match(LINE_BREAK_PATTERN)?.[0] ?? "\n",
  };
}

function toOffset(text: string, position: Position, markLength: number): number {
  let lineStart = 0;
  for (let line = 0; line < position.line; line += 1) {
    const nextBreak = text.indexOf("\n", lineStart);
    if (nextBreak === -1) return text.length;
    lineStart = nextBreak + 1;
  }
  const character = position.character - (position.line === 0 ? markLength : 0);
  return Math.min(text.length, lineStart + Math.max(0, character));
}

/** Converts offsets to positions. Offsets must not decrease, so a long file is read only once. */
function createPositionReader(text: string, markLength: number): (offset: number) => Position {
  let line = 0;
  let lineStart = 0;
  let nextBreak = text.indexOf("\n");
  return (offset) => {
    while (nextBreak !== -1 && nextBreak < offset) {
      line += 1;
      lineStart = nextBreak + 1;
      nextBreak = text.indexOf("\n", lineStart);
    }
    return { line, character: offset - lineStart + (line === 0 ? markLength : 0) };
  };
}

/** The file's text and selection. Null while several cursors are active. */
export function readFileEditorSelection(editor: FileEditor): MarkdownSelection | null {
  const { selections } = editor.getViewState();
  const selection = selections?.[0];
  if (!selection || selections.length > 1) return null;
  const { text, markLength } = readSource(editor);
  return {
    text,
    start: toOffset(text, selection.start, markLength),
    end: toOffset(text, selection.end, markLength),
  };
}

/** Applies a change as one undo step. Line breaks outside its edits stay as they are. */
export function applyFileEditorChange(editor: FileEditor, change: MarkdownTextChange): void {
  const { text, markLength, lineBreak } = readSource(editor);
  const toPosition = createPositionReader(text, markLength);
  const edits = change.edits.map((edit) => ({
    range: { start: toPosition(edit.from), end: toPosition(edit.to) },
    newText: edit.insert.replaceAll("\n", lineBreak),
  }));
  const last = edits.at(-1);
  if (last) {
    // The editor merges a lone insertion with typing beside it, and one undo would remove both. An
    // extra empty edit keeps this a step of its own.
    editor.applyEdits([
      ...edits,
      { range: { start: last.range.end, end: last.range.end }, newText: "" },
    ]);
  }
  const toNextPosition = createPositionReader(change.text, markLength);
  const start = toNextPosition(change.start);
  editor.setSelections([{ start, end: toNextPosition(change.end), direction: "forward" }]);
  editor.focus({ preventScroll: true });
}

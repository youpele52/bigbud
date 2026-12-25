/** Replaces `from`..`to` with `insert`. Lists are ordered by position and never overlap. */
export interface TextEdit {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

/** Markdown source after an edit, with the selection to restore. */
export interface MarkdownTextChange {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

export function applyTextEdits(text: string, edits: ReadonlyArray<TextEdit>): string {
  let result = "";
  let cursor = 0;
  for (const edit of edits) {
    result += text.slice(cursor, edit.from) + edit.insert;
    cursor = edit.to;
  }
  return result + text.slice(cursor);
}

/** Moves an offset past earlier edits. `after` puts it behind text inserted exactly there. */
export function mapTextOffset(
  offset: number,
  edits: ReadonlyArray<TextEdit>,
  bias: "before" | "after",
): number {
  let shift = 0;
  for (const edit of edits) {
    if (edit.from > offset || (edit.from === offset && bias === "before")) break;
    if (offset < edit.to) return edit.from + shift + edit.insert.length;
    shift += edit.insert.length - (edit.to - edit.from);
  }
  return offset + shift;
}

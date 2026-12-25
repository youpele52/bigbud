/** Replaces `from`..`to` with `insert`. Lists are ordered by position and never overlap. */
export interface TextEdit {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

/** Markdown source after an edit, with the selection to restore. */
export interface MarkdownTextChange {
  /** The edits that produce `text`, for editors that must leave everything else untouched. */
  readonly edits: ReadonlyArray<TextEdit>;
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

/** The smallest single edit that turns `before` into `after`. */
export function textDifference(before: string, after: string): TextEdit {
  const shortest = Math.min(before.length, after.length);
  let from = 0;
  while (from < shortest && before[from] === after[from]) from += 1;
  let kept = 0;
  while (kept < shortest - from && before.at(-1 - kept) === after.at(-1 - kept)) kept += 1;
  return { from, to: before.length - kept, insert: after.slice(from, after.length - kept) };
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

/**
 * E4d large-file editing: a line edit replaces whole lines of the text and updates the line
 * starts in place of a full rescan. The new text is built from slices of the old one (the
 * engine joins them lazily), so a one-line edit of a 300 MiB file costs a pass over the line
 * starts, not over the text.
 *
 * @module FilePreview.largeEdit.logic
 */
import { lineStarts } from "./FilePreview.largeText.logic";

export type LineStarts = Uint32Array | Float64Array;

/** The text of line `line` (no line break) and where it ends. */
export function lineBounds(contents: string, starts: LineStarts, line: number) {
  const start = starts[line]!;
  const end = line + 1 < starts.length ? starts[line + 1]! - 1 : contents.length;
  return { start, end };
}

/**
 * Replaces lines `from` up to (not including) `to` with `text` (which may hold line breaks)
 * and returns the new text and its line starts.
 */
export function replaceLines(
  contents: string,
  starts: LineStarts,
  from: number,
  to: number,
  text: string,
): { readonly contents: string; readonly starts: LineStarts } {
  if (!(from >= 0 && to > from && to <= starts.length))
    throw new RangeError(`replaceLines needs 0 <= from < to <= lines (${from}, ${to})`);
  const start = starts[from]!;
  const end = lineBounds(contents, starts, to - 1).end;
  const next = contents.slice(0, start) + text + contents.slice(end);
  const delta = text.length - (end - start);
  const inner: number[] = [];
  for (let index = text.indexOf("\n"); index >= 0; index = text.indexOf("\n", index + 1))
    inner.push(start + index + 1);
  const count = starts.length - (to - from - 1) + inner.length;
  const out = next.length < 2 ** 32 ? new Uint32Array(count) : new Float64Array(count);
  out.set(starts.subarray(0, from + 1));
  out.set(inner, from + 1);
  const tail = from + 1 + inner.length;
  for (let line = to; line < starts.length; line += 1)
    out[tail + line - to] = starts[line]! + delta;
  return { contents: next, starts: out };
}

/** Per view (file): the line starts of the text it showed last (edits keep it current). */
const cached = new Map<string, { contents: string; starts: LineStarts }>();

/** Line starts for `contents` in view `key`, reusing the ones an edit just produced. */
export function startsFor(contents: string, key = ""): LineStarts {
  const slot = cached.get(key);
  if (slot && slot.contents === contents) return slot.starts;
  const starts = lineStarts(contents);
  cached.set(key, { contents, starts });
  return starts;
}

/** Records the starts an edit computed, so the next render doesn't rescan the text. */
export function rememberStarts(contents: string, starts: LineStarts, key = ""): void {
  cached.set(key, { contents, starts });
}

/** Lets go of a closed view's text and starts. */
export function forgetStarts(key: string): void {
  cached.delete(key);
}

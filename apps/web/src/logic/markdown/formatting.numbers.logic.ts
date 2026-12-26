import { LINE_MARKER_PATTERN } from "./lines.logic";
import type { TextEdit } from "./textEdits.logic";

export interface MarkedLine {
  /** Where the marker starts, after any indentation and quote markers. */
  readonly from: number;
  readonly indentation: string;
  readonly marker: string;
}

interface Level {
  /** Column where nested lines start, before and after numbering. */
  contentColumn: number;
  nextContentColumn: number;
  count: number;
}

function columnOf(indentation: string): number {
  return indentation.replaceAll("\t", "    ").length;
}

/** Keeps the unselected lines nested below the last item under its new, possibly wider marker. */
function indentNestedLines(text: string, last: MarkedLine, levels: Level[]): TextEdit[] {
  const edits: TextEdit[] = [];
  if (!last.marker) return edits;
  let lineBreak = text.indexOf("\n", last.from);
  while (lineBreak !== -1) {
    const lineStart = lineBreak + 1;
    lineBreak = text.indexOf("\n", lineStart);
    const line = text.slice(lineStart, lineBreak === -1 ? text.length : lineBreak);
    if (!line.trim()) continue;
    const indentation = LINE_MARKER_PATTERN.exec(line)?.[1] ?? "";
    while (levels.length > 0 && columnOf(indentation) < levels.at(-1)!.contentColumn) levels.pop();
    const level = levels.at(-1);
    if (!level) break;
    const shift = level.nextContentColumn - level.contentColumn;
    const from = lineStart + indentation.length;
    if (shift > 0) edits.push({ from, to: from, insert: " ".repeat(shift) });
  }
  return edits;
}

/**
 * Numbers the lines, counted per nesting level. Nested lines move right when their parent's new
 * marker is wider, because Markdown would otherwise end the nesting.
 */
export function numberLines(text: string, lines: ReadonlyArray<MarkedLine>): TextEdit[] {
  const levels: Level[] = [];
  const edits = lines.map((line): TextEdit => {
    const column = columnOf(line.indentation);
    while (levels.length > 1 && column < levels.at(-2)!.contentColumn) levels.pop();
    let level = levels.at(-1);
    if (!level || column >= level.contentColumn) {
      level = { contentColumn: 0, nextContentColumn: 0, count: 0 };
      levels.push(level);
    }
    const parent = levels.at(-2);
    const shift = parent ? Math.max(0, parent.nextContentColumn - column) : 0;
    level.count += 1;
    const marker = `${level.count}. `;
    // A checkbox belongs to the item's text, so nested lines start before it.
    const listMarker = line.marker.replace(/\[.*/, "");
    level.contentColumn = column + Math.max(2, listMarker.length);
    level.nextContentColumn = column + shift + marker.length;
    const to = line.from + line.marker.length;
    return { from: line.from, to, insert: " ".repeat(shift) + marker };
  });
  const last = lines.at(-1);
  return last ? edits.concat(indentNestedLines(text, last, levels)) : edits;
}

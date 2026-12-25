export interface TextRange {
  readonly start: number;
  readonly end: number;
}

/** Group 1 is quote markers and indentation, group 2 the list, checklist or heading marker. */
export const LINE_MARKER_PATTERN =
  /^((?: {0,3}>)*[ \t]*)((?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?|#{1,6}[ \t]+)?/;

/** The lines touched by a selection. One that ends at a line start does not include that line. */
export function selectedLines(text: string, start: number, end: number): TextRange[] {
  const lastOffset = end > start && text[end - 1] === "\n" ? end - 1 : end;
  const lines: TextRange[] = [];
  // A negative position would search from 0 and find a line break that comes after the start.
  let lineStart = start === 0 ? 0 : text.lastIndexOf("\n", start - 1) + 1;
  while (lineStart <= lastOffset) {
    const nextBreak = text.indexOf("\n", lineStart);
    const lineEnd = nextBreak === -1 ? text.length : nextBreak;
    lines.push({ start: lineStart, end: lineEnd });
    lineStart = lineEnd + 1;
  }
  return lines;
}

export interface CodeFence {
  /** Start of the opening line, and of the marker on it. A list or quote marker may come first. */
  readonly start: number;
  readonly markerStart: number;
  /** Start of the first line inside the block. */
  readonly contentStart: number;
  /** Start of the closing line, or the end of the text when the block is never closed. */
  readonly contentEnd: number;
  /** End of the closing line, without its line break. */
  readonly end: number;
}

const OPENING_PATTERN =
  /^((?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t])))*[ \t]*)(`{3,}(?!.*`)|~{3,})/;
const CLOSING_PATTERN = /^(?:[ \t]*>)*[ \t]*(`{3,}|~{3,})[ \t]*$/;

/** The fenced code blocks in Markdown source, in order. */
export function findCodeFences(text: string): CodeFence[] {
  const fences: CodeFence[] = [];
  let open:
    | (Pick<CodeFence, "start" | "markerStart" | "contentStart"> & { marker: string })
    | null = null;
  let start = 0;
  for (const line of text.split("\n")) {
    const end = start + line.length;
    if (open) {
      const closing = CLOSING_PATTERN.exec(line)?.[1];
      if (closing?.startsWith(open.marker)) {
        const { marker: _marker, ...opening } = open;
        fences.push({ ...opening, contentEnd: start, end });
        open = null;
      }
    } else {
      const opening = OPENING_PATTERN.exec(line);
      if (opening) {
        const markerStart = start + opening[1]!.length;
        const contentStart = Math.min(end + 1, text.length);
        open = { start, markerStart, contentStart, marker: opening[2]! };
      }
    }
    start = end + 1;
  }
  if (open) {
    const { marker: _marker, ...opening } = open;
    fences.push({ ...opening, contentEnd: text.length, end: text.length });
  }
  return fences;
}

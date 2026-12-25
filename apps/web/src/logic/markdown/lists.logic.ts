import { findCodeFences } from "./fences.logic";
import { applyTextEdits, type MarkdownTextChange, type TextEdit } from "./textEdits.logic";

const LIST_ITEM_PATTERN = /^([ \t]*)(?:([-*+])|(\d{1,9})([.)]))([ \t]+)(\[[ xX]\][ \t]+)?/;

/** Shifts the numbers after a new item up by one, as long as they were already counting up. */
function renumberFollowingItems(
  text: string,
  from: number,
  item: { indent: string; delimiter: string; number: number },
): TextEdit[] {
  const edits: TextEdit[] = [];
  let expected = item.number + 1;
  let offset = from;
  while (offset < text.length) {
    const lineEnd = text.indexOf("\n", offset);
    const line = text.slice(offset, lineEnd === -1 ? text.length : lineEnd);
    const match = LIST_ITEM_PATTERN.exec(line);
    const indent = /^[ \t]*/.exec(line)?.[0] ?? "";
    if (line.trim() && indent.length <= item.indent.length) {
      if (
        !match?.[3] ||
        indent !== item.indent ||
        match[4] !== item.delimiter ||
        Number(match[3]) !== expected
      ) {
        break;
      }
      const start = offset + indent.length;
      edits.push({ from: start, to: start + match[3].length, insert: String(expected + 1) });
      expected += 1;
    }
    if (lineEnd === -1) break;
    offset = lineEnd + 1;
  }
  return edits;
}

/**
 * The change for a new line inside a Markdown list: the next marker, or the end of the list when the
 * current item is empty. Null means the line break should behave normally.
 */
export function continueMarkdownList(text: string, cursor: number): MarkdownTextChange | null {
  const lineStart = text.lastIndexOf("\n", cursor - 1) + 1;
  const nextBreak = text.indexOf("\n", cursor);
  const lineEnd = nextBreak === -1 ? text.length : nextBreak;
  const line = text.slice(lineStart, lineEnd);
  const match = LIST_ITEM_PATTERN.exec(line);
  if (!match || cursor < lineStart + match[0].length) return null;
  const isCode = findCodeFences(text).some(
    (fence) => lineStart >= fence.start && lineStart <= fence.end,
  );
  if (isCode) return null;

  const [marker, indent = "", bullet, digits, delimiter = "", spacing = " ", task] = match;
  if (!line.slice(marker.length).trim()) {
    const edits = [{ from: lineStart, to: lineEnd, insert: "" }];
    return { edits, text: applyTextEdits(text, edits), start: lineStart, end: lineStart };
  }

  const number = Number(digits) + 1;
  const nextMarker = bullet ?? `${number}${delimiter}`;
  const insert = `\n${indent}${nextMarker}${spacing}${task ? "[ ] " : ""}`;
  const edits: TextEdit[] = [{ from: cursor, to: cursor, insert }];
  if (digits) {
    edits.push(
      ...renumberFollowingItems(text, lineEnd + 1, { indent, delimiter, number: Number(digits) }),
    );
  }
  const nextCursor = cursor + insert.length;
  return { edits, text: applyTextEdits(text, edits), start: nextCursor, end: nextCursor };
}

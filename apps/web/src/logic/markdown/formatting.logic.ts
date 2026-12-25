import type { MarkdownFormatAction } from "@bigbud/contracts/server/ipc.desktopMarkdownFormatting.ts";

import {
  insertReference,
  insertRule,
  insertTable,
  toggleCodeBlock,
  toggleQuote,
  toggleTasksDone,
} from "./formatting.blocks.logic";
import { clearFormatting } from "./formatting.clear.logic";
import { numberLines } from "./formatting.numbers.logic";
import { LINE_MARKER_PATTERN, selectedLines, type TextRange } from "./lines.logic";
import {
  applyTextEdits,
  mapTextOffset,
  type MarkdownTextChange,
  type TextEdit,
} from "./textEdits.logic";

type InlineAction = Extract<MarkdownFormatAction, "bold" | "italic" | "strikethrough" | "code">;
type LineAction = Extract<
  MarkdownFormatAction,
  "bullets" | "numbers" | "tasks" | `heading-${string}`
>;

const INLINE_MARKERS: Record<InlineAction, string> = {
  bold: "**",
  italic: "*",
  strikethrough: "~~",
  code: "`",
};

interface InlineSegment extends TextRange {
  /** Where the line's own text starts, after any list or heading marker. */
  readonly contentStart: number;
  readonly lineEnd: number;
}

/** Markdown markers cannot span blocks or touch spaces, so format each line's own words. */
function inlineSegments(text: string, start: number, end: number, char: string): InlineSegment[] {
  return selectedLines(text, start, end).flatMap((line) => {
    const prefix = LINE_MARKER_PATTERN.exec(text.slice(line.start, line.end))?.[0].length ?? 0;
    const contentStart = line.start + prefix;
    let from = Math.max(start, contentStart);
    let to = Math.min(end, line.end);
    // A selection may hold one of a pair of markers. Leave both outside the segment.
    while (from < to && (/\s/.test(text[from]!) || text[from] === char)) from += 1;
    while (to > from && (/\s/.test(text[to - 1]!) || text[to - 1] === char)) to -= 1;
    return from < to ? [{ start: from, end: to, contentStart, lineEnd: line.end }] : [];
  });
}

/** `***both***` is bold and italic, so count the run instead of looking for one marker. */
function runHasMarker(length: number, action: InlineAction): boolean {
  if (action === "bold") return length >= 2;
  if (action === "italic") return length % 2 === 1;
  if (action === "strikethrough") return length === 2;
  return length === 1;
}

/** Runs that could open or close this formatting. One between spaces is a literal character. */
function findMarkerRuns(text: string, range: TextRange, action: InlineAction): TextRange[] {
  const char = INLINE_MARKERS[action][0]!;
  const runs: TextRange[] = [];
  for (let index = range.start; index < range.end; index += 1) {
    if (text[index] !== char) continue;
    const start = index;
    while (index + 1 < range.end && text[index + 1] === char) index += 1;
    const end = index + 1;
    const isLiteral = /^\s?$/.test(text[start - 1] ?? "") && /^\s?$/.test(text[end] ?? "");
    if (!isLiteral && runHasMarker(end - start, action)) runs.push({ start, end });
  }
  return runs;
}

/**
 * Edits that toggle one segment. A fully formatted segment loses its markers. A partly formatted one
 * becomes formatted as a whole. Null when its markers do not pair up, so nothing can be broken.
 */
function toggleSegment(
  text: string,
  segment: InlineSegment,
  action: InlineAction,
): { isFormatted: boolean; edits: TextEdit[] } | null {
  const marker = INLINE_MARKERS[action];
  const runs = findMarkerRuns(text, { start: segment.contentStart, end: segment.lineEnd }, action);
  const opening = runs.find((run) => run.end === segment.start);
  const closing = runs.find((run) => run.start === segment.end);
  const before = runs.filter((run) => run.end < segment.start);
  const inside = runs.filter((run) => run.start >= segment.start && run.end <= segment.end);
  const involved = inside.length + (opening ? 1 : 0) + (closing ? 1 : 0);
  // A marker that nothing closes is a plain character, such as the one in `*.ts`.
  const opensHere = opening && /^\s?$/.test(text[opening.start - 1] ?? "");
  const isInsidePair = before.length % 2 === 1 && runs.length > before.length && !opensHere;
  if (isInsidePair || involved % 2 === 1) return null;

  if (opening && closing && inside.length === 0) {
    return {
      isFormatted: true,
      edits: [
        { from: segment.start - marker.length, to: segment.start, insert: "" },
        { from: segment.end, to: segment.end + marker.length, insert: "" },
      ],
    };
  }
  return {
    isFormatted: false,
    edits: [
      ...(opening ? [] : [{ from: segment.start, to: segment.start, insert: marker }]),
      ...inside.map((run) => ({ from: run.start, to: run.start + marker.length, insert: "" })),
      ...(closing ? [] : [{ from: segment.end, to: segment.end, insert: marker }]),
    ],
  };
}

function formatInline(
  text: string,
  start: number,
  end: number,
  action: InlineAction,
): MarkdownTextChange | null {
  const marker = INLINE_MARKERS[action];
  if (start === end) {
    const edits = [{ from: start, to: end, insert: marker + marker }];
    const cursor = start + marker.length;
    return { edits, text: applyTextEdits(text, edits), start: cursor, end: cursor };
  }
  const segments = inlineSegments(text, start, end, marker[0]!);
  const toggles = segments.flatMap((segment) => toggleSegment(text, segment, action) ?? []);
  const first = segments[0];
  const last = segments.at(-1);
  if (!first || !last || toggles.length !== segments.length) return null;
  const remove = toggles.every((toggle) => toggle.isFormatted);
  const edits = toggles.flatMap((toggle) => (remove || !toggle.isFormatted ? toggle.edits : []));
  return {
    edits,
    text: applyTextEdits(text, edits),
    start: mapTextOffset(first.start, edits, "after"),
    end: mapTextOffset(last.end, edits, "before"),
  };
}

function lineMarker(action: LineAction): string {
  if (action === "bullets") return "- ";
  if (action === "tasks") return "- [ ] ";
  return `${"#".repeat(Number(action.slice("heading-".length)))} `;
}

function hasLineMarker(marker: string, action: LineAction): boolean {
  if (action === "bullets") return /^[-*+][ \t]+$/.test(marker);
  if (action === "numbers") return /^\d/.test(marker);
  if (action === "tasks") return /\[[ xX]\]/.test(marker);
  return marker.trimEnd() === lineMarker(action).trimEnd();
}

/** The marker for a line. A ticked task stays ticked when the lines around it join the checklist. */
function nextMarker(marker: string, action: LineAction): string {
  return action === "tasks" && hasLineMarker(marker, action) ? marker : lineMarker(action);
}

function formatLines(
  text: string,
  start: number,
  end: number,
  action: LineAction,
): MarkdownTextChange {
  const allLines = selectedLines(text, start, end);
  const written = allLines.filter((line) => text.slice(line.start, line.end).trim());
  const lines = (written.length > 0 ? written : allLines.slice(0, 1)).map((line) => {
    const match = LINE_MARKER_PATTERN.exec(text.slice(line.start, line.end));
    const indentation = match?.[1] ?? "";
    return { from: line.start + indentation.length, indentation, marker: match?.[2] ?? "" };
  });
  const remove = lines.every((line) => hasLineMarker(line.marker, action));
  const edits =
    action === "numbers" && !remove
      ? numberLines(text, lines)
      : lines.map((line) => ({
          from: line.from,
          to: line.from + line.marker.length,
          insert: remove ? "" : nextMarker(line.marker, action),
        }));
  return {
    edits,
    text: applyTextEdits(text, edits),
    start: mapTextOffset(start, edits, "after"),
    end: mapTextOffset(end, edits, "after"),
  };
}

/** Formats a selection of Markdown source. Null when there is nothing to change. */
export function formatMarkdownText(
  text: string,
  start: number,
  end: number,
  action: MarkdownFormatAction,
): MarkdownTextChange | null {
  switch (action) {
    case "bold":
    case "italic":
    case "strikethrough":
    case "code":
      return formatInline(text, start, end, action);
    case "clear":
      return clearFormatting(text, start, end);
    case "link":
    case "image":
      return insertReference(text, start, end, action);
    case "toggle-tasks-done":
      return toggleTasksDone(text, start, end);
    case "quote":
      return toggleQuote(text, start, end);
    case "code-block":
      return toggleCodeBlock(text, start, end);
    case "rule":
      return insertRule(text, start, end);
    case "table":
      return insertTable(text, start, end);
    default:
      return formatLines(text, start, end, action);
  }
}

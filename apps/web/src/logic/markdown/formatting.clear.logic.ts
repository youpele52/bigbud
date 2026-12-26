import { findCodeFences } from "./fences.logic";
import { LINE_MARKER_PATTERN, selectedLines } from "./lines.logic";
import {
  applyTextEdits,
  mapTextOffset,
  type MarkdownTextChange,
  type TextEdit,
} from "./textEdits.logic";

/** Escapes and addresses may hold marker characters that are not formatting. */
const LITERAL_PATTERN =
  /\\[!-/:-@[-`{-~]|\]\([^()\n]{0,2000}\)|<[^<>\s]{1,2000}>|https?:\/\/[^\s)]+?(?=[*~]*(?:[\s)]|$))/g;
/** Stands in for code spans and literal text. A symbol, so it counts as punctuation. */
const FILLER = "\uFFFC";
const PUNCTUATION_PATTERN = /[\p{P}\p{S}]/u;
const HORIZONTAL_LINE_PATTERN = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;

interface FormattedSpan {
  readonly start: number;
  readonly end: number;
  readonly markerLength: number;
}

function findCodeSpans(line: string): FormattedSpan[] {
  const runs = [...line.matchAll(/`+/g)].map((match) => ({
    start: match.index,
    length: match[0].length,
  }));
  // Look up each run's partner once, so a line full of backticks stays quick.
  const partners: (number | undefined)[] = [];
  const nextByLength = new Map<number, number>();
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    partners[index] = nextByLength.get(runs[index]!.length);
    nextByLength.set(runs[index]!.length, index);
  }
  const spans: FormattedSpan[] = [];
  for (let index = 0; index < runs.length; index += 1) {
    const { start, length } = runs[index]!;
    const partner = partners[index];
    const isEscaped = /(?<!\\)(?:\\\\)*\\$/.test(line.slice(Math.max(0, start - 8), start));
    if (partner === undefined || isEscaped) continue;
    spans.push({ start, end: runs[partner]!.start + length, markerLength: length });
    index = partner;
  }
  return spans;
}

function touchesSpaceOrPunctuation(side: string): boolean {
  return !side.trim() || PUNCTUATION_PATTERN.test(side);
}

/** Pairs markers in one pass. A regular expression would take seconds on a long line of them. */
function findEmphasis(line: string): FormattedSpan[] {
  const spans: FormattedSpan[] = [];
  const open: { marker: string; start: number }[] = [];
  const openCounts = new Map<string, number>();
  for (const match of line.matchAll(/\*+|_+|~+/g)) {
    const marker = match[0];
    const start = match.index;
    const end = start + marker.length;
    if (marker[0] === "~" ? marker.length !== 2 : marker.length > 3) continue;
    const before = line.slice(Math.max(0, start - 1), start);
    const after = line.slice(end, end + 1);
    const isName = marker[0] === "_";
    // Beside punctuation, Markdown needs a space or more punctuation on the marker's other side.
    const isRightFlanking =
      /\S/.test(before) && (!PUNCTUATION_PATTERN.test(before) || touchesSpaceOrPunctuation(after));
    const isLeftFlanking =
      /\S/.test(after) && (!PUNCTUATION_PATTERN.test(after) || touchesSpaceOrPunctuation(before));
    const canClose = isRightFlanking && !(isName && /[\p{L}\p{N}]/u.test(after));
    const canOpen = isLeftFlanking && !(isName && /[\p{L}\p{N}]/u.test(before));
    if (canClose && openCounts.get(marker)) {
      let opening = open.pop()!;
      openCounts.set(opening.marker, openCounts.get(opening.marker)! - 1);
      while (opening.marker !== marker) {
        opening = open.pop()!;
        openCounts.set(opening.marker, openCounts.get(opening.marker)! - 1);
      }
      spans.push({ start: opening.start, end, markerLength: marker.length });
    } else if (canOpen) {
      open.push({ marker, start });
      openCounts.set(marker, (openCounts.get(marker) ?? 0) + 1);
    }
  }
  return spans;
}

function findFormattedSpans(line: string): FormattedSpan[] {
  const code = findCodeSpans(line);
  let prose = "";
  let offset = 0;
  for (const span of code) {
    prose += line.slice(offset, span.start) + FILLER.repeat(span.end - span.start);
    offset = span.end;
  }
  prose += line.slice(offset);
  const masked = prose.replace(LITERAL_PATTERN, (match) => FILLER.repeat(match.length));
  return code.concat(findEmphasis(masked));
}

/**
 * Removes bold, italic, strikethrough and inline code that touch the selection. Lines selected in
 * full also lose their heading, list and quote markers. Links, images and code blocks stay, because
 * removing them would lose content. Without a selection this clears the current line.
 */
export function clearFormatting(
  text: string,
  start: number,
  end: number,
): MarkdownTextChange | null {
  const fences = findCodeFences(text);
  const edits = selectedLines(text, start, end).flatMap((line): TextEdit[] => {
    if (fences.some((fence) => line.start >= fence.start && line.end <= fence.end)) return [];
    const value = text.slice(line.start, line.end);
    if (HORIZONTAL_LINE_PATTERN.test(value)) return [];
    const prefix = LINE_MARKER_PATTERN.exec(value)?.[0] ?? "";
    const contentStart = line.start + prefix.length;
    const contentEnd = line.start + value.trimEnd().length;
    const isWholeLine = start === end || (start <= contentStart && end >= contentEnd);
    const from = start === end ? line.start : start;
    const to = start === end ? line.end : end;
    const spans = findFormattedSpans(text.slice(contentStart, line.end))
      .map((span) => ({
        markerLength: span.markerLength,
        start: span.start + contentStart,
        end: span.end + contentStart,
      }))
      .filter((span) => span.start < to && span.end > from);
    const indent = /^[ \t]*/.exec(prefix)![0].length;
    const markers = spans.flatMap((span): TextEdit[] => [
      { from: span.start, to: span.start + span.markerLength, insert: "" },
      { from: span.end - span.markerLength, to: span.end, insert: "" },
    ]);
    if (isWholeLine && prefix.length > indent) {
      markers.push({ from: line.start + indent, to: contentStart, insert: "" });
    }
    return markers.toSorted((left, right) => left.from - right.from);
  });
  if (edits.length === 0) return null;
  return {
    edits,
    text: applyTextEdits(text, edits),
    start: mapTextOffset(start, edits, "after"),
    end: mapTextOffset(end, edits, "after"),
  };
}

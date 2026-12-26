import { findCodeFences } from "./fences.logic";
import { LINE_MARKER_PATTERN, selectedLines } from "./lines.logic";
import {
  applyTextEdits,
  mapTextOffset,
  type MarkdownTextChange,
  type TextEdit,
} from "./textEdits.logic";

const QUOTE_PATTERN = /^( {0,3})>[ \t]?/;
const TASK_PATTERN = /^(?: {0,3}>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[([ xX])\](?=\s|$)/;
const WEB_ADDRESS_PATTERN = /^https?:\/\/\S+$/;

const ADDRESS_PLACEHOLDER = "https://";
const TABLE = "| Column 1 | Column 2 |\n| --- | --- |\n|  |  |\n|  |  |";
const TABLE_FIRST_HEADER = "Column 1";

export function toggleQuote(text: string, start: number, end: number): MarkdownTextChange {
  const lines = selectedLines(text, start, end).map((line) => ({
    start: line.start,
    value: text.slice(line.start, line.end),
  }));
  const written = lines.filter((line) => line.value.trim());
  const remove = written.length > 0 && written.every((line) => QUOTE_PATTERN.test(line.value));
  const edits = lines.flatMap((line): TextEdit[] => {
    if (!remove) {
      // Blank lines are marked too, so the selection stays one quote.
      const insert = line.value.trim() || lines.length === 1 ? "> " : ">";
      return [{ from: line.start, to: line.start, insert }];
    }
    const match = QUOTE_PATTERN.exec(line.value);
    if (!match) return [];
    const from = line.start + match[1]!.length;
    return [{ from, to: line.start + match[0].length, insert: "" }];
  });
  return {
    edits,
    text: applyTextEdits(text, edits),
    start: mapTextOffset(start, edits, "after"),
    end: mapTextOffset(end, edits, "after"),
  };
}

function longestBacktickRun(text: string): number {
  return (text.match(/`+/g) ?? []).reduce((longest, run) => Math.max(longest, run.length), 0);
}

/** Wraps the selected lines in a code block, or unwraps the block that holds the selection. */
export function toggleCodeBlock(text: string, start: number, end: number): MarkdownTextChange {
  const lines = selectedLines(text, start, end);
  const selected = { start: lines[0]!.start, end: lines.at(-1)!.end };
  const fences = findCodeFences(text);
  const fence = fences.find((item) => selected.start >= item.start && selected.end <= item.end);
  if (fence) {
    const isClosed = fence.contentEnd < fence.end;
    // The block may open on a list item's own line, whose marker must stay.
    const hasListMarker = /[^\s>]/.test(text.slice(fence.start, fence.markerStart));
    const from = hasListMarker ? fence.markerStart : fence.start;
    // Without a line below, the text after the marker is all there is, not a language name.
    const isOnlyLine = !text.slice(fence.start, fence.end).includes("\n");
    const markerLength = /^(?:`+|~+)/.exec(text.slice(fence.markerStart))![0].length;
    const to = isOnlyLine ? fence.markerStart + markerLength : fence.contentStart;
    const edits: TextEdit[] = [{ from, to, insert: "" }];
    if (isClosed) {
      // Also drop the line break before the closing line, unless the block has no content.
      const contentEnd = Math.max(fence.contentStart, fence.contentEnd - 1);
      edits.push({ from: contentEnd, to: fence.end, insert: "" });
    }
    return {
      edits,
      text: applyTextEdits(text, edits),
      start: mapTextOffset(start, edits, "after"),
      end: mapTextOffset(end, edits, "after"),
    };
  }

  // A block that is only partly selected is wrapped whole, or its two halves would come apart.
  const overlapping = fences.filter(
    (item) => item.start <= selected.end && item.end >= selected.start,
  );
  const from = Math.min(selected.start, ...overlapping.map((item) => item.start));
  const to = Math.max(selected.end, ...overlapping.map((item) => item.end));
  const content = text.slice(from, to);
  const marker = "`".repeat(Math.max(3, longestBacktickRun(content) + 1));
  // Matching the least indented line keeps the block inside its list item.
  const indent = content
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => /^[ \t]*/.exec(line)![0])
    .reduce(
      (least, item) => (item.length < least.length ? item : least),
      /^[ \t]*/.exec(content)![0],
    );
  const opening = `${indent}${marker}\n`;
  const edits = [
    { from, to: from, insert: opening },
    { from: to, to, insert: `\n${indent}${marker}` },
  ];
  return {
    edits,
    text: applyTextEdits(text, edits),
    start: start + opening.length,
    end: Math.min(end, to) + opening.length,
  };
}

/** Puts a block on its own lines below the selection, with the blank lines Markdown needs. */
function insertBlock(
  text: string,
  selection: { start: number; end: number },
  block: string,
  select: { start: number; end: number },
): MarkdownTextChange {
  const lastLine = selectedLines(text, selection.start, selection.end).at(-1)!;
  const line =
    findCodeFences(text).find(
      (fence) => lastLine.start >= fence.start && lastLine.end <= fence.end,
    ) ?? lastLine;
  const isBlank = !text.slice(line.start, line.end).trim();
  const from = isBlank ? line.start : line.end;
  const before = text.slice(0, from);
  const after = text.slice(line.end);
  const leading = !before.trim() ? "" : /\n[ \t]*\n$/.test(before) ? "" : isBlank ? "\n" : "\n\n";
  const trailing = !after ? "\n" : /^\n[ \t]*(?:\n|$)/.test(after) ? "" : "\n";
  const blockStart = from + leading.length;
  const edits = [{ from, to: line.end, insert: leading + block + trailing }];
  return {
    edits,
    text: applyTextEdits(text, edits),
    start: blockStart + select.start,
    end: blockStart + select.end,
  };
}

export function insertRule(text: string, start: number, end: number): MarkdownTextChange {
  // Past the line break that always follows, ready for the next paragraph.
  return insertBlock(text, { start, end }, "---", { start: 4, end: 4 });
}

export function insertTable(text: string, start: number, end: number): MarkdownTextChange {
  const header = TABLE.indexOf(TABLE_FIRST_HEADER);
  const select = { start: header, end: header + TABLE_FIRST_HEADER.length };
  return insertBlock(text, { start, end }, TABLE, select);
}

/**
 * Turns the selection into a link or image and selects the part still to be typed: the address, or
 * the text when an address was selected. Null when the selection cannot be a label.
 */
export function insertReference(
  text: string,
  start: number,
  end: number,
  kind: "link" | "image",
): MarkdownTextChange | null {
  // List and heading markers stay in front of the label.
  const line = selectedLines(text, start, start)[0]!;
  const prefix = LINE_MARKER_PATTERN.exec(text.slice(line.start, line.end))?.[0].length ?? 0;
  const labelFrom = Math.max(start, line.start + prefix);
  const raw = text.slice(labelFrom, end);
  const selected = raw.trim();
  if (/[[\]\n]/.test(selected)) return null;
  const from = labelFrom + (selected ? raw.indexOf(selected) : 0);
  const to = selected ? from + selected.length : Math.max(labelFrom, end);
  const isAddress = WEB_ADDRESS_PATTERN.test(selected);
  const opening = kind === "image" ? "![" : "[";
  const placeholder = kind === "image" ? "image description" : "link text";
  const label = !selected || isAddress ? placeholder : selected;
  const address = !isAddress
    ? ADDRESS_PLACEHOLDER
    : /[()]/.test(selected)
      ? `<${selected}>`
      : selected;
  const labelStart = from + opening.length;
  const addressStart = labelStart + label.length + "](".length;
  const insert = `${opening}${label}](${address})`;
  const edits = [{ from, to, insert }];
  return {
    edits,
    text: applyTextEdits(text, edits),
    start: isAddress ? labelStart : addressStart,
    end: isAddress ? labelStart + label.length : addressStart + address.length,
  };
}

function selectedTasks(text: string, start: number, end: number) {
  return selectedLines(text, start, end).flatMap((line) => {
    const match = TASK_PATTERN.exec(text.slice(line.start, line.end));
    // The match ends at the closing bracket, just after the tick.
    return match
      ? [{ tickOffset: line.start + match[0].length - 2, isDone: match[1] !== " " }]
      : [];
  });
}

/** What ticking the selected tasks would do. Null when no task is selected. */
export function describeSelectedTasks(
  text: string,
  start: number,
  end: number,
): "tick" | "untick" | null {
  const tasks = selectedTasks(text, start, end);
  if (tasks.length === 0) return null;
  return tasks.every((task) => task.isDone) ? "untick" : "tick";
}

export function toggleTasksDone(
  text: string,
  start: number,
  end: number,
): MarkdownTextChange | null {
  const state = describeSelectedTasks(text, start, end);
  if (!state) return null;
  const edits = selectedTasks(text, start, end).map((task) => ({
    from: task.tickOffset,
    to: task.tickOffset + 1,
    insert: state === "tick" ? (task.isDone ? text[task.tickOffset]! : "x") : " ",
  }));
  return { edits, text: applyTextEdits(text, edits), start, end };
}

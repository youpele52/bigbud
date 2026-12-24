/** Reads the live xterm buffer for command suggestions. Read-only. */
import type { IBufferCell, Terminal } from "@xterm/xterm";
import { isSuggestion } from "./TerminalPrediction.screen";

export interface SuggestionCell {
  /** "" for an empty cell. */
  readonly text: string;
  /** 0 for the right half of a wide character, 2 for a wide character. */
  readonly width: number;
  /** Dim or grey, as shells draw their own suggestions; only an extra signal. */
  readonly suggestion: boolean;
}

/** Rows one command line may wrap across (as the prediction's password check reads). */
export const SUGGESTION_MAX_LINE_ROWS = 8;

/** A row that follows its content when the scrollback is trimmed (an xterm marker). */
export interface SuggestionMarker {
  /** The row now, or -1 once the row was trimmed away or the marker disposed. */
  readonly line: number;
  dispose(): void;
}

export interface SuggestionScreen {
  readonly cols: number;
  readonly cursorX: number;
  /** Absolute buffer row of the cursor. */
  readonly row: number;
  readonly alternate: boolean;
  /** The viewport shows the newest rows. */
  readonly atBottom: boolean;
  cell(x: number, row: number): SuggestionCell;
  /** The cell is empty or a space; cheaper than `cell`, as its style is never read. */
  blank(x: number, row: number): boolean;
  /** The row continues the previous one (soft wrap). */
  isWrapped(row: number): boolean;
  /** Text of cells `start..end` of a row, spaces kept. */
  text(row: number, start: number, end: number): string;
  /** A marker on the cursor row, or null (the alternate buffer has none). */
  markCursorRow(): SuggestionMarker | null;
}

export const isBlankCell = (cell: SuggestionCell) => cell.text === "" || cell.text === " ";

export function terminalSuggestionScreen(terminal: Terminal): SuggestionScreen {
  const buffer = () => terminal.buffer.active;
  // One cell object for every read: scans run per key over rows of cells.
  let reused: IBufferCell | undefined;
  const read = (x: number, row: number) => {
    const line = buffer().getLine(row);
    if (!line) return undefined;
    reused ??= buffer().getNullCell();
    return line.getCell(x, reused);
  };
  return {
    get cols() {
      return terminal.cols;
    },
    get cursorX() {
      return buffer().cursorX;
    },
    get row() {
      return buffer().baseY + buffer().cursorY;
    },
    get alternate() {
      return buffer().type === "alternate";
    },
    get atBottom() {
      return buffer().viewportY >= buffer().baseY;
    },
    cell(x, row) {
      const cell = read(x, row);
      return cell
        ? { text: cell.getChars(), width: cell.getWidth(), suggestion: isSuggestion(cell) }
        : { text: "", width: 1, suggestion: false };
    },
    blank(x, row) {
      const chars = read(x, row)?.getChars() ?? "";
      return chars === "" || chars === " ";
    },
    isWrapped: (row) => buffer().getLine(row)?.isWrapped ?? false,
    text: (row, start, end) => buffer().getLine(row)?.translateToString(false, start, end) ?? "",
    // xterm returns no marker while the alternate buffer is active.
    markCursorRow: () => (buffer().type === "normal" ? (terminal.registerMarker(0) ?? null) : null),
  };
}

/** Every cell from `x` to the row end is blank. */
export function blankFrom(screen: SuggestionScreen, row: number, x: number): boolean {
  for (let column = x; column < screen.cols; column++) if (!screen.blank(column, row)) return false;
  return true;
}

/**
 * Cells after the cursor are blank up to a run of `gap` blanks or the row end, so whatever
 * follows (a right-hand prompt) is not part of the input.
 */
export function blankAfter(screen: SuggestionScreen, row: number, x: number, gap = 4): boolean {
  for (let column = x; column < screen.cols; column++) {
    if (!screen.blank(column, row)) return false;
    if (column - x + 1 >= gap) return true;
  }
  return true;
}

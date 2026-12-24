/** Pure rules of predictive typing: what a key is, what may be covered, and what an echo looks like. */
export interface PredictionCell {
  readonly text: string;
  /** Ghost text a shell draws after the cursor (dim or grey), which typing may cover. */
  readonly suggestion: boolean;
}

export interface PredictionScreen {
  readonly cols: number;
  readonly cursorX: number;
  /** Absolute buffer row of the cursor. */
  readonly row: number;
  readonly alternate: boolean;
  cell(x: number, row: number): PredictionCell;
  /** Text of the cursor's logical line, up to the cursor. */
  lineText(row: number): string;
}

export type PredictionKey =
  | { readonly op: "char"; readonly text: string }
  | { readonly op: "erase" | "left" | "right" };

/** Confirmed state of the line being typed on; `typed` covers the cells `start..end`. */
export interface PredictionLine {
  readonly row: number;
  readonly start: number;
  /** Text before the first tracked key; it must not change while the line is tracked. */
  readonly prefix: string;
  cursor: number;
  typed: string[];
}

export interface PendingPrediction {
  readonly op: PredictionKey["op"];
  /** Cell written or blanked; unused for moves. */
  readonly x: number;
  readonly text: string;
  readonly cursor: number;
  readonly at: number;
}

// Trailing mask characters are allowed: tracking can restart partway through a masked entry.
const PASSWORD_PROMPT =
  /(?<![a-z])(?:password|passphrase|passcode|pin|secret|token|otp|verification code)s?(?![a-z]).*[:：?][\s*•●]*$/i;

export function isPasswordPrompt(text: string): boolean {
  return PASSWORD_PROMPT.test(text);
}

/** Null for anything that is not modelled: Enter, controls, sequences, pasted text. */
export function classifyPredictionKey(data: string): PredictionKey | null {
  if (data.length === 1) {
    const code = data.charCodeAt(0);
    if (code === 0x7f || code === 0x08) return { op: "erase" };
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa1 && code <= 0x24f && code !== 0xad))
      return { op: "char", text: data };
    return null;
  }
  if (data === "\x1b[D" || data === "\x1bOD") return { op: "left" };
  if (data === "\x1b[C" || data === "\x1bOC") return { op: "right" };
  return null;
}

const isBlank = (text: string) => text === "" || text === " ";

/** Only blanks and suggestions may lie from `from` up to a run of four blanks or the row end. */
export function isClearToCover(screen: PredictionScreen, from: number): boolean {
  for (let x = from, blanks = 0; x < screen.cols && blanks < 4; x++) {
    const cell = screen.cell(x, screen.row);
    if (cell.suggestion) blanks = 0;
    else if (isBlank(cell.text)) blanks++;
    else return false;
  }
  return true;
}

export function isOnLine(line: PredictionLine, screen: PredictionScreen, cursor: number): boolean {
  return (
    screen.row === line.row &&
    screen.cursorX === cursor &&
    screen.lineText(line.row).startsWith(line.prefix)
  );
}

/** Cells (by column) as they will be once these predictions are echoed; "" is blank. */
export function predictedCells(pending: readonly PendingPrediction[]): Map<number, string> {
  const cells = new Map<number, string>();
  for (const item of pending) {
    if (item.op === "char") cells.set(item.x, item.text);
    else if (item.op === "erase") cells.set(item.x, "");
  }
  return cells;
}

/**
 * How many leading predictions the screen now shows, or 0. A state that looks like the confirmed
 * one (typed then erased) proves nothing and is never counted.
 */
export function echoedCount(
  line: PredictionLine,
  pending: readonly PendingPrediction[],
  screen: PredictionScreen,
): number {
  const before = (x: number) => line.typed[x - line.start] ?? "";
  for (let count = 1; count <= pending.length; count++) {
    const cursor = pending[count - 1]!.cursor;
    if (!isOnLine(line, screen, cursor)) continue;
    const cells = [...predictedCells(pending.slice(0, count))];
    if (cursor === line.cursor && cells.every(([x, text]) => text === before(x))) continue;
    const shown = cells.every(([x, text]) => {
      const cell = screen.cell(x, line.row);
      if (text === "") return cell.suggestion || isBlank(cell.text);
      return text === " " ? isBlank(cell.text) : cell.text === text;
    });
    if (shown) return count;
  }
  return 0;
}

/** Moves echoed predictions into the confirmed line state. */
export function commitPredictions(
  line: PredictionLine,
  echoed: readonly PendingPrediction[],
): void {
  for (const item of echoed) {
    if (item.op === "char") line.typed[item.x - line.start] = item.text;
    else if (item.op === "erase") line.typed.length = item.x - line.start;
    line.cursor = item.cursor;
  }
}

/** Column just past the typed text after these predictions. */
export function typedEnd(line: PredictionLine, pending: readonly PendingPrediction[]): number {
  let end = line.start + line.typed.length;
  for (const item of pending) {
    if (item.op === "char") end = item.x + 1;
    else if (item.op === "erase") end = item.x;
  }
  return end;
}

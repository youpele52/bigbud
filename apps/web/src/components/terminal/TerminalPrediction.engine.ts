/**
 * Predictive typing state machine (terminal engine plan, Phase 2). No DOM and no xterm: it sees
 * typed input, a screen reader and a clock. Nothing is shown until the program has visibly echoed
 * a character on the current line, and any doubt drops every guess. It never changes input.
 */
import {
  classifyPredictionKey,
  commitPredictions,
  echoedCount,
  isClearToCover,
  isOnLine,
  isPasswordPrompt,
  predictedCells,
  typedEnd,
  type PendingPrediction,
  type PredictionKey,
  type PredictionLine,
  type PredictionScreen,
} from "./TerminalPrediction.engine.logic";

export type { PredictionScreen } from "./TerminalPrediction.engine.logic";

export const PREDICTION_MAX_PENDING = 64;
const SHOW_ABOVE_MS = 30;
const HIDE_BELOW_MS = 20;
const MIN_TIMEOUT_MS = 500;
const LATENCY_WEIGHT = 0.3;

export interface PredictionView {
  readonly cells: ReadonlyArray<{
    readonly x: number;
    readonly row: number;
    readonly text: string;
  }>;
  readonly cursor: { readonly x: number; readonly row: number } | null;
}

export class TerminalPredictionEngine {
  private line: PredictionLine | null = null;
  private pending: PendingPrediction[] = [];
  private trusted = false;
  private active = false;
  private latency: number | null = null;
  /** Last unmodelled input (Enter, control, paste). */
  private barrierAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly screen: PredictionScreen,
    private readonly now: () => number,
  ) {}

  get pendingCount(): number {
    return this.pending.length;
  }

  /** Clock time at which the oldest guess is given up, or null. */
  get deadline(): number | null {
    const head = this.pending[0];
    return head ? head.at + Math.max(MIN_TIMEOUT_MS, 4 * (this.latency ?? 0)) : null;
  }

  get view(): PredictionView | null {
    const last = this.pending.at(-1);
    if (!this.trusted || !this.active || !last || !this.line || this.screen.alternate) return null;
    const { row } = this.line;
    return {
      cells: [...predictedCells(this.pending)].map(([x, text]) => ({ x, row, text })),
      cursor: { x: last.cursor, row },
    };
  }

  reset(): void {
    this.line = null;
    this.pending = [];
    this.trusted = false;
  }

  /** Input the model cannot follow: whatever is typed next may be echoed out of context. */
  interrupt(): void {
    this.reset();
    this.barrierAt = this.now();
  }

  expire(now: number): void {
    const deadline = this.deadline;
    if (deadline !== null && now >= deadline) this.reset();
  }

  input(data: string): void {
    const at = this.now();
    this.expire(at);
    const key = classifyPredictionKey(data);
    if (!key) return this.interrupt();
    if (this.screen.alternate || this.pending.length >= PREDICTION_MAX_PENDING) return this.reset();
    if (!this.pending.length && this.line && !isOnLine(this.line, this.screen, this.line.cursor))
      this.reset();
    if (!this.line) {
      if (key.op !== "char") return this.reset();
      const prefix = this.screen.lineText(this.screen.row);
      if (isPasswordPrompt(prefix)) return;
      const { row, cursorX } = this.screen;
      this.line = { row, start: cursorX, cursor: cursorX, prefix, typed: [] };
    }
    const next = this.predict(this.line, key, at);
    if (next) this.pending.push(next);
    else this.reset();
  }

  private predict(line: PredictionLine, key: PredictionKey, at: number): PendingPrediction | null {
    const cursor = this.pending.at(-1)?.cursor ?? line.cursor;
    const end = typedEnd(line, this.pending);
    const item = (x: number, next: number, text = "") => ({
      op: key.op,
      x,
      text,
      cursor: next,
      at,
    });
    switch (key.op) {
      case "char": {
        if (cursor < end || cursor >= this.screen.cols - 1) return null;
        // Cells up to the furthest guess are our own, even while an erase is unechoed.
        const own = Math.max(
          line.start + line.typed.length,
          ...this.pending.map((pending) => (pending.op === "char" ? pending.x + 1 : 0)),
        );
        if (!isClearToCover(this.screen, Math.max(cursor, own))) return null;
        return item(cursor, cursor + 1, key.text);
      }
      case "erase":
        return cursor === end && cursor > line.start ? item(cursor - 1, cursor - 1) : null;
      case "left":
        return cursor > line.start ? item(cursor, cursor - 1) : null;
      case "right":
        return cursor < end ? item(cursor, cursor + 1) : null;
    }
  }

  /** Call after the emulator has parsed program output. */
  output(): void {
    const now = this.now();
    this.expire(now);
    const line = this.line;
    if (!line) return;
    if (this.screen.alternate) return this.reset();
    for (;;) {
      const count = echoedCount(line, this.pending, this.screen);
      if (!count) break;
      const echoed = this.pending.splice(0, count);
      commitPredictions(line, echoed);
      for (const item of echoed) this.sample(now - item.at);
      if (echoed.some((item) => this.provesEcho(line, item, now))) this.trusted = true;
    }
    // Unmoved cursor means the echo is still on its way; anything else was not predicted.
    if (!isOnLine(line, this.screen, line.cursor)) this.reset();
  }

  /**
   * Stricter than confirmation. A mask ("*"), a space, a line without a prompt, or a key typed
   * less than one round trip after Enter (the tty may echo it before a password prompt turns
   * echo off) says nothing about whether this line echoes.
   */
  private provesEcho(line: PredictionLine, item: PendingPrediction, now: number): boolean {
    return (
      item.op === "char" &&
      item.x < line.cursor &&
      line.typed[item.x - line.start] === item.text &&
      !/[\s*•●]/.test(item.text) &&
      line.prefix.trim() !== "" &&
      item.at - this.barrierAt >= now - item.at
    );
  }

  private sample(latency: number): void {
    this.latency =
      this.latency === null ? latency : this.latency + LATENCY_WEIGHT * (latency - this.latency);
    if (this.latency > SHOW_ABOVE_MS) this.active = true;
    else if (this.latency < HIDE_BELOW_MS) this.active = false;
  }
}

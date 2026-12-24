/**
 * Where the command line being typed is, per view. Pure: no DOM, no timers, no RPC. Marked mode
 * follows tagged shell markers; screen mode recognises prompts on screen. Anything unexpected
 * drops the anchor, and nothing is suggested until the next prompt.
 */
import type { SuggestionKey } from "./TerminalSuggestion.keys";
import type { SuggestionMark } from "./TerminalSuggestion.marks";
import { MarkedTypeAhead, type Cell } from "./TerminalSuggestion.tracker.marked";
import { ScreenReadiness } from "./TerminalSuggestion.tracker.screen";
import {
  isBlankCell,
  SUGGESTION_MAX_LINE_ROWS,
  type SuggestionMarker,
  type SuggestionScreen,
} from "./TerminalSuggestion.screen";

export type { Cell } from "./TerminalSuggestion.tracker.marked";

/** A `D` with no `A` this long after it also means a prompt (one that failed to emit `A`). */
export const FINISHED_PROMPT_FALLBACK_MS = 1000;

export interface SuggestionLine {
  readonly text: string;
  readonly anchor: Cell;
  readonly row: number;
  readonly cursorX: number;
}

/** Keys used on the current line that make its screen text unreliable as the command. */
export interface LineEdits {
  /** ← : the cursor may sit inside the input. */
  readonly movedLeft: boolean;
  /** A control or escape other than arrows, Backspace and Tab (Ctrl-R, Home), or a paste. */
  readonly other: boolean;
}

export type TrackerEvent = "prompt" | "closed";

/** The anchor column and a marker on its row, so scrollback trimming never shifts it. */
interface Anchor {
  readonly x: number;
  readonly marker: SuggestionMarker;
}

export class SuggestionTracker {
  mode: "screen" | "marked" = "screen";
  private open = false;
  /** The prompt is open but its first key has not been sent yet. */
  private awaitingFirstKey = false;
  private anchor: Anchor | null = null;
  private echoSeen = false;
  private lastPrintable: string | null = null;
  private edits: LineEdits = { movedLeft: false, other: false };
  private finishedAt: number | null = null;
  private readonly typeAhead = new MarkedTypeAhead();
  private readonly readiness = new ScreenReadiness();

  /** A prompt is open: suggestions may be shown once there is an echoed line. */
  get promptOpen(): boolean {
    return this.open;
  }

  get echoed(): boolean {
    return this.echoSeen;
  }

  get lineEdits(): LineEdits {
    return this.edits;
  }

  /** A printable key sent now types on the prompt line: its first key, or at an echoed line. */
  onPromptLine(screen: SuggestionScreen): boolean {
    if (!this.open) return false;
    return this.awaitingFirstKey || (this.echoSeen && this.lineText(screen) !== null);
  }

  /** The next time `tick` may change something, or null. */
  dueAt(): number | null {
    if (this.mode === "marked")
      return this.finishedAt === null ? null : this.finishedAt + FINISHED_PROMPT_FALLBACK_MS;
    return this.open ? null : this.readiness.dueAt();
  }

  mark(mark: SuggestionMark, now: number): TrackerEvent | null {
    if (mark.kind === "finished") {
      if (this.mode === "marked" && !this.open) this.finishedAt = now;
      return null;
    }
    this.mode = "marked";
    this.finishedAt = null;
    if (mark.kind === "running") {
      this.typeAhead.clear();
      return this.close();
    }
    // A restored prompt marks the pane, but its anchor waits for the next live prompt.
    if (mark.restored) return this.close();
    return this.openMarked();
  }

  /** Re-evaluates timers: screen-mode readiness and the marked `D` fallback. */
  tick(screen: SuggestionScreen, now: number, idle: boolean): TrackerEvent | null {
    if (this.mode === "marked") {
      if (this.finishedAt === null || now < this.finishedAt + FINISHED_PROMPT_FALLBACK_MS)
        return null;
      // A `D` alone may come from a program in front of the shell (a remote shell over `ssh`):
      // without a live `A`, the fallback waits until the shell has no child running.
      if (!idle) return null;
      this.finishedAt = null;
      return this.openMarked();
    }
    if (this.open || !this.readiness.ready(screen, now, idle)) return null;
    if (!this.anchorAt(screen, screen.cursorX)) return null;
    this.open = true;
    this.awaitingFirstKey = true;
    return "prompt";
  }

  /** Input as sent to the PTY, before its echo. */
  input(key: SuggestionKey, screen: SuggestionScreen, now: number): TrackerEvent | null {
    if (!this.open) {
      if (this.mode === "marked") this.typeAhead.observe(key, screen.alternate);
      else if (key.kind !== "printable" && key.kind !== "edit") this.readiness.rearm(now);
      return null;
    }
    if (key.kind === "enter") {
      this.readiness.rearm(now);
      return this.close();
    }
    if (key.kind === "signal" || key.kind === "clear") return this.restart(now, true);
    if (this.awaitingFirstKey) {
      this.awaitingFirstKey = false;
      if (this.mode === "marked") {
        const cell = this.typeAhead.anchor(screen);
        if (!cell || !this.anchorAt(screen, cell.x)) return this.close();
      } else {
        const anchor = this.anchorCell();
        if (screen.cursorX !== anchor?.x || screen.row !== anchor.row) {
          // Text appeared that bigbud did not see as an echo of its own keys: skip this prompt.
          this.readiness.skipped = true;
          return this.close();
        }
      }
    }
    if (key.kind === "edit") this.noteEdit(key.edit === "left", key.edit === "other");
    this.lastPrintable = key.kind === "printable" ? key.text : null;
    return null;
  }

  output(screen: SuggestionScreen, now: number): TrackerEvent | null {
    if (!this.open) {
      this.readiness.output(now);
      this.typeAhead.answered();
      return null;
    }
    if (this.anchor && this.lastPrintable !== null) {
      const line = this.lineText(screen);
      if (line !== null && line.endsWith(this.lastPrintable)) this.echoSeen = true;
    }
    // Also a marker trimmed from the scrollback with its row.
    if (this.anchor && this.lineText(screen) === null) return this.restart(now, false);
    return null;
  }

  /** Input that bypassed `input` (a deferred paste) reached the shell. */
  interrupt(): void {
    if (this.open && this.anchor) this.noteEdit(false, true);
    else if (this.mode === "marked") this.typeAhead.pasted();
  }

  /**
   * A full-screen program started or ended. Its keys were never type-ahead, so the next prompt
   * keeps its suggestions unless a key it never answered may have reached the shell.
   */
  bufferSwitched(now: number): void {
    const raced = this.typeAhead.raced;
    this.reset(now);
    if (this.mode === "marked" && !raced) this.typeAhead.clear();
  }

  /** Resize, buffer switch, reconnect, restart or a new generation. */
  reset(now: number, newShell = false): void {
    this.close();
    this.finishedAt = null;
    this.typeAhead.clear();
    // Input sent around a reset (a clipboard-protocol paste) was never seen as type-ahead.
    if (this.mode === "marked" && !newShell) this.typeAhead.taint();
    this.readiness.rearm(now);
    if (newShell) {
      this.mode = "screen";
      this.readiness.forget();
    }
  }

  /** The echoed line from the anchor to the cursor, when the cursor is at the end of input. */
  line(screen: SuggestionScreen): SuggestionLine | null {
    if (!this.open || !this.echoSeen || screen.alternate) return null;
    const anchor = this.anchorCell();
    const text = this.lineText(screen);
    if (!anchor || text === null || text.length === 0) return null;
    const under = screen.cell(screen.cursorX, screen.row);
    const next = screen.cell(screen.cursorX + 1, screen.row);
    if (screen.cursorX < screen.cols && (!isBlankCell(under) || under.suggestion)) return null;
    if (screen.cursorX + 1 < screen.cols && (!isBlankCell(next) || next.suggestion)) return null;
    return { text, anchor, row: screen.row, cursorX: screen.cursorX };
  }

  /** Anchor-to-cursor text across wrapped rows, or null when the cursor left the line. */
  lineText(screen: SuggestionScreen): string | null {
    const anchor = this.anchorCell();
    if (!anchor) return null;
    const { row, cursorX } = screen;
    if (row < anchor.row || row - anchor.row >= SUGGESTION_MAX_LINE_ROWS) return null;
    if (row === anchor.row) return cursorX < anchor.x ? null : screen.text(row, anchor.x, cursorX);
    let text = screen.text(anchor.row, anchor.x, screen.cols);
    for (let y = anchor.row + 1; y <= row; y++) {
      if (!screen.isWrapped(y)) return null;
      text += screen.text(y, 0, y === row ? cursorX : screen.cols);
    }
    return text;
  }

  /** The anchor cell now, or null when there is none or its row left the scrollback. */
  private anchorCell(): Cell | null {
    const anchor = this.anchor;
    if (!anchor || anchor.marker.line < 0) return null;
    return { x: anchor.x, row: anchor.marker.line };
  }

  /** Anchors at column `x` of the cursor row; false when no marker can be placed. */
  private anchorAt(screen: SuggestionScreen, x: number): boolean {
    this.freshLine();
    const marker = screen.markCursorRow();
    if (marker) this.anchor = { x, marker };
    return marker !== null;
  }

  private noteEdit(movedLeft: boolean, other: boolean): void {
    this.edits = {
      movedLeft: this.edits.movedLeft || movedLeft,
      other: this.edits.other || other,
    };
  }

  /** Drops the anchor (and its marker) and everything learnt about the line. */
  private freshLine(): void {
    this.anchor?.marker.dispose();
    this.anchor = null;
    this.echoSeen = false;
    this.lastPrintable = null;
    this.edits = { movedLeft: false, other: false };
  }

  private openMarked(): TrackerEvent {
    this.freshLine();
    this.open = true;
    this.awaitingFirstKey = true;
    return "prompt";
  }

  /**
   * Ctrl-C or Ctrl-L (`redrawn`): the shell shows its prompt again, so a marked pane anchors at
   * the next key. A cursor that left the line (a search mode, a menu) waits for the next prompt.
   */
  private restart(now: number, redrawn: boolean): TrackerEvent {
    if (this.mode === "marked") {
      if (!redrawn) return this.close();
      // The same prompt is redrawn without a new `A`: anchor again at the next key.
      this.freshLine();
      this.awaitingFirstKey = true;
      this.typeAhead.clear();
      return "closed";
    }
    this.readiness.rearm(now);
    return this.close();
  }

  private close(): TrackerEvent {
    this.freshLine();
    this.open = false;
    this.awaitingFirstKey = false;
    return "closed";
  }
}

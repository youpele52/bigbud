/**
 * Coexistence with the shell's own suggestions (zsh-autosuggestions, fish, PSReadLine, ble.sh).
 * A pane is native when the shell reports a feature or when bigbud sees one draw after a typed
 * key. Native panes get no bigbud ghost with the default setting, and no key is ever taken from
 * the shell.
 */
import {
  blankAfter,
  blankFrom,
  isBlankCell,
  type SuggestionScreen,
} from "./TerminalSuggestion.screen";

/** Output quiet after a key's echo before bigbud draws (Phase 0 A0.8 measured ~1 ms). */
export const SUGGESTION_QUIET_MS = 50;
const ROWS_BELOW = 3;

interface Burst {
  readonly row: number;
  /** Rows below the cursor that were blank when the key was sent. */
  readonly blankBelow: readonly number[];
  /**
   * Text already followed the cursor when the key was sent (the shell's suggestion for the
   * previous key, or input the cursor moved back into): only suggestion-styled text counts.
   */
  readonly styledOnly: boolean;
}

export class SuggestionNative {
  /** The shell said it draws suggestions (`native=<name>`); cleared by `native=none`. */
  private reported = false;
  /** bigbud saw the shell draw one; lasts for the runtime generation. */
  private observed = false;
  /** Marked mode: this prompt reported `native=none` and had a clean observed burst. */
  private reportedNone = false;
  private cleanBurst = false;
  /** One full clean prompt cycle: the quiet window is no longer needed. */
  private proven = false;
  private burst: Burst | null = null;
  private lastOutputAt = Number.NEGATIVE_INFINITY;

  get native(): boolean {
    return this.reported || this.observed;
  }

  /** bigbud must wait for quiet before drawing (until the pane is proven clean). */
  get quietRequired(): boolean {
    return !this.proven;
  }

  /** The time the current burst ends, or null when none is open. */
  burstEndsAt(): number | null {
    return this.burst ? this.lastOutputAt + SUGGESTION_QUIET_MS : null;
  }

  quietEndsAt(): number {
    return this.lastOutputAt + SUGGESTION_QUIET_MS;
  }

  quietAt(now: number): boolean {
    return now >= this.lastOutputAt + SUGGESTION_QUIET_MS;
  }

  /** A tagged prompt; `native` is undefined for restored markers that carry no report. */
  prompt(native: string | undefined): void {
    this.reportedNone = native === "none";
    this.cleanBurst = false;
    if (native === undefined) return;
    this.reported = native !== "none";
  }

  /** A tagged command start ends the prompt cycle. */
  commandStarted(): void {
    if (this.reportedNone && this.cleanBurst && !this.native) this.proven = true;
    this.reportedNone = false;
    this.cleanBurst = false;
  }

  /** A printable key typed on the prompt line (its first key, or an echoed line): watch its echo. */
  printableKey(screen: SuggestionScreen, now: number): void {
    const blankBelow: number[] = [];
    for (let row = screen.row + 1; row <= screen.row + ROWS_BELOW; row++)
      if (blankFrom(screen, row, 0)) blankBelow.push(row);
    const styledOnly = !blankAfter(screen, screen.row, screen.cursorX);
    this.burst = { row: screen.row, blankBelow, styledOnly };
    this.lastOutputAt = now;
  }

  /** Tab, Enter, arrows, controls and pastes are never observed. */
  otherKey(): void {
    this.burst = null;
  }

  output(now: number): void {
    this.lastOutputAt = now;
  }

  /**
   * After bigbud drew its ghost, the shell drew under it too (a late async suggestion): latch so
   * the ghost hides in this frame and nothing is accepted.
   */
  lateSuggestion(
    screen: SuggestionScreen,
    ghost: { readonly x: number; readonly row: number; readonly text: string },
  ): boolean {
    if (screen.row !== ghost.row || screen.cursorX !== ghost.x) return false;
    for (let x = ghost.x; x < ghost.x + ghost.text.length && x < screen.cols; x++)
      if (!screen.blank(x, ghost.row)) return (this.observed = true);
    return false;
  }

  /** Called once a burst is quiet: records whether the shell drew a suggestion during it. */
  settle(screen: SuggestionScreen, now: number): void {
    const burst = this.burst;
    if (!burst || !this.quietAt(now)) return;
    this.burst = null;
    // Text right after the cursor (a suggestion may start with one space, as " status" does
    // after "git"), or new text on the rows below (a suggestion list). A key typed at the end of
    // the line leaves nothing of the user's own after the cursor; a key typed before text that
    // was already there counts only suggestion-styled text, as the user's own is not styled.
    const { cursorX: x, row } = screen;
    const after = [screen.cell(x, row), ...(x + 1 < screen.cols ? [screen.cell(x + 1, row)] : [])];
    const drew =
      row === burst.row &&
      (burst.styledOnly
        ? after.some((cell) => !isBlankCell(cell) && cell.suggestion)
        : after.some((cell) => !isBlankCell(cell)) ||
          burst.blankBelow.some((below) => !blankFrom(screen, below, 0)));
    if (drew) this.observed = true;
    // Unstyled text still after the cursor proves nothing either way.
    else if (!burst.styledOnly || after.every(isBlankCell)) this.cleanBurst = true;
  }

  /** A new shell (restart, reconnect, generation change) forgets everything. */
  forget(): void {
    this.reported = false;
    this.observed = false;
    this.reportedNone = false;
    this.cleanBurst = false;
    this.proven = false;
    this.burst = null;
  }
}

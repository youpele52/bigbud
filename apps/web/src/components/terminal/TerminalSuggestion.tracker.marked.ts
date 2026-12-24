/**
 * Marked mode: the shell reports prompts (`A`) and command starts (`C`). The anchor is the
 * cursor when the first key of a prompt is sent; type-ahead echoed by the shell joins the line.
 */
import type { SuggestionKey } from "./TerminalSuggestion.keys";
import type { SuggestionScreen } from "./TerminalSuggestion.screen";

const TYPE_AHEAD_MAX = 256;

export interface Cell {
  readonly x: number;
  readonly row: number;
}

export class MarkedTypeAhead {
  private text = "";
  /** Editing keys, a paste, a reset or overflow: this prompt's line cannot be trusted. */
  private dirty = false;
  /** Keys sent on the alternate screen since the full-screen program last drew. */
  private unanswered = 0;
  /** A deferred paste may land after the program in front has gone. */
  private pastePending = false;

  /** Input sent while a command runs. */
  observe(key: SuggestionKey, alternate: boolean): void {
    if (alternate) {
      this.unanswered += 1;
      return;
    }
    if (key.kind === "signal") return;
    if (key.kind === "enter") return this.clear();
    if (key.kind === "printable") {
      this.text += key.text;
      if (this.text.length > TYPE_AHEAD_MAX) {
        this.text = this.text.slice(-TYPE_AHEAD_MAX);
        this.dirty = true;
      }
      return;
    }
    this.dirty = true;
  }

  /** Input that bypassed the key path (a paste) or was lost (a reset) went to the shell. */
  taint(): void {
    this.dirty = true;
  }

  /** A deferred paste (a file drop or upload) went out while the prompt was closed. */
  pasted(): void {
    this.dirty = true;
    this.pastePending = true;
  }

  clear(): void {
    this.text = "";
    this.dirty = false;
    this.unanswered = 0;
    this.pastePending = false;
  }

  /** The program in front drew: it read the keys sent so far. */
  answered(): void {
    this.unanswered = 0;
  }

  /**
   * Keys sent on the alternate screen went to the full-screen program. It answers the key that
   * ends it (less's `q`, vim's Enter) by exiting, so only a second unanswered key may have
   * reached the shell instead.
   */
  get raced(): boolean {
    return this.unanswered > 1 || this.pastePending;
  }

  /**
   * The anchor at the first key of a prompt, or null when the prompt gets no suggestions
   * (unmatched or edited type-ahead). Type-ahead never spans rows.
   */
  anchor(screen: SuggestionScreen): Cell | null {
    const { cursorX: x, row } = screen;
    const text = this.text;
    const dirty = this.dirty;
    this.clear();
    if (dirty) return null;
    if (!text) return { x, row };
    const width = [...text].length;
    if (width > x || screen.text(row, x - width, x) !== text) return null;
    return { x: x - width, row };
  }
}

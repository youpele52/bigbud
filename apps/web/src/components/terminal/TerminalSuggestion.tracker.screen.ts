/**
 * Screen mode: no tagged markers, so the prompt is recognised on screen. A prompt is ready after
 * 150 ms of quiet with the cursor after the pane's prompt mark and nothing else on the row.
 */
import { isPasswordPrompt } from "./TerminalPrediction.engine.logic";
import {
  blankAfter,
  SUGGESTION_MAX_LINE_ROWS,
  type SuggestionScreen,
} from "./TerminalSuggestion.screen";

export const SCREEN_READY_QUIET_MS = 150;
const PROMPT_MARK_CHARS = new Set(["$", "%", "#", ">", "❯", "➜", "λ"]);

/** The prompt mark ending `text` (its last non-space character and one trailing space). */
export function promptMarkOf(text: string): string | null {
  const trimmed = text.trimEnd();
  const char = [...trimmed].at(-1);
  if (!char || !PROMPT_MARK_CHARS.has(char)) return null;
  return text.length > trimmed.length ? `${char} ` : char;
}

function logicalLineBefore(screen: SuggestionScreen): string {
  let text = screen.text(screen.row, 0, screen.cursorX);
  for (
    let row = screen.row;
    row > 0 && screen.row - row < SUGGESTION_MAX_LINE_ROWS && screen.isWrapped(row);
    row--
  )
    text = screen.text(row - 1, 0, screen.cols) + text;
  return text;
}

export class ScreenReadiness {
  /** Learned at the first ready prompt of the view; later prompts must end with it. */
  private mark: string | null = null;
  /** This prompt was skipped (unexpected text before the first key); wait for a re-arm. */
  skipped = false;
  quietSince = Number.NEGATIVE_INFINITY;

  /** Enter, Ctrl-C, clear, resize, reconnect: evaluate again after a fresh quiet period. */
  rearm(now: number): void {
    this.skipped = false;
    this.quietSince = now;
  }

  output(now: number): void {
    this.quietSince = now;
  }

  /** Forgets the learned mark (a new shell). */
  forget(): void {
    this.mark = null;
  }

  dueAt(): number {
    return this.quietSince + SCREEN_READY_QUIET_MS;
  }

  /** True when the cursor sits at a ready prompt; the foreground must be known and idle. */
  ready(screen: SuggestionScreen, now: number, idle: boolean): boolean {
    // "" means the view's first ready line had no prompt mark: it stays off.
    if (this.skipped || !idle || this.mark === "" || now < this.dueAt()) return false;
    if (screen.alternate || !screen.atBottom) return false;
    const before = screen.text(screen.row, 0, screen.cursorX);
    if (!before.trim() || isPasswordPrompt(logicalLineBefore(screen))) return false;
    if (!blankAfter(screen, screen.row, screen.cursorX)) return false;
    const mark = promptMarkOf(before);
    if (this.mark === null) this.mark = mark ?? "";
    if (!mark) return false;
    return before.endsWith(this.mark);
  }
}

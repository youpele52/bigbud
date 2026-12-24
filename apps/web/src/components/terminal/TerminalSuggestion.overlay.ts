/**
 * Draws the faded suggestion after the cursor, above the emulator's screen and below the
 * prediction layer. Nothing is written into xterm or its history; one node is reused.
 */
import type { Terminal } from "@xterm/xterm";
import type { SuggestionScreen } from "./TerminalSuggestion.screen";

export interface SuggestionGhost {
  readonly x: number;
  readonly row: number;
  /** Exactly the text shown, one cell per character. */
  readonly text: string;
}

/**
 * The part of `suffix` that fits from the cursor: it ends at the first non-blank cell, the row
 * end, a wide character or any character that is not one plain cell. It never wraps.
 */
export function fitGhost(
  screen: SuggestionScreen,
  suffix: string,
  cellWidth: (char: string) => number = plainCellWidth,
): SuggestionGhost | null {
  const { cursorX: x, row, cols } = screen;
  let text = "";
  let column = x;
  for (const char of suffix) {
    if (column >= cols || cellWidth(char) !== 1) break;
    if (!screen.blank(column, row)) break;
    text += char;
    column++;
  }
  return text ? { x, row, text } : null;
}

/**
 * 1 for characters that surely take one cell (Latin, Greek, Cyrillic, no combining marks);
 * 0 for anything else, which ends the ghost rather than risk drawing it misaligned.
 */
export function plainCellWidth(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  if (char.length !== 1) return 0;
  if (code >= 0x20 && code <= 0x7e) return 1;
  if (code >= 0xa0 && code <= 0x2ff && code !== 0xad) return 1;
  return code >= 0x370 && code <= 0x52f ? 1 : 0;
}

export class TerminalSuggestionOverlay {
  private layer: HTMLDivElement | null = null;
  private node: HTMLDivElement | null = null;
  shown: SuggestionGhost | null = null;

  constructor(private readonly terminal: Terminal) {}

  hide(): void {
    this.shown = null;
    if (this.layer) this.layer.style.display = "none";
  }

  render(ghost: SuggestionGhost | null): void {
    const screen = this.terminal.element?.querySelector<HTMLElement>(".xterm-screen");
    const { buffer, cols, rows, options } = this.terminal;
    const active = buffer.active;
    if (!ghost || !screen || active.viewportY < active.baseY) return this.hide();
    const width = screen.clientWidth / cols;
    const height = screen.clientHeight / rows;
    if (!(width > 0 && height > 0)) return this.hide();
    if (!this.layer || !this.node) {
      this.layer = document.createElement("div");
      this.layer.className = "terminal-command-suggestion";
      this.layer.setAttribute("aria-hidden", "true");
      this.layer.style.cssText =
        "position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:9";
      this.node = document.createElement("div");
      this.layer.append(this.node);
    }
    if (this.layer.parentElement !== screen) screen.append(this.layer);
    this.layer.style.display = "";
    Object.assign(this.node.style, {
      position: "absolute",
      whiteSpace: "pre",
      left: `${ghost.x * width}px`,
      top: `${(ghost.row - active.viewportY) * height}px`,
      width: `${ghost.text.length * width}px`,
      height: `${height}px`,
      lineHeight: `${height}px`,
      fontFamily: options.fontFamily ?? "monospace",
      fontSize: `${options.fontSize ?? 14}px`,
      fontWeight: String(options.fontWeight ?? "normal"),
      letterSpacing: "0px",
      color: options.theme?.foreground ?? "#ffffff",
      opacity: "0.45",
      background: "transparent",
    } satisfies Partial<CSSStyleDeclaration>);
    if (this.node.textContent !== ghost.text) this.node.textContent = ghost.text;
    this.shown = ghost;
  }

  dispose(): void {
    this.layer?.remove();
    this.layer = null;
    this.node = null;
    this.shown = null;
  }
}

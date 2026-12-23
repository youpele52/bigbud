/**
 * Draws predictions above the emulator's screen. Nothing is written into xterm or its history.
 * DOM nodes are reused, so typing causes no React render and no node churn.
 */
import type { Terminal } from "@xterm/xterm";
import type { PredictionView } from "./TerminalPrediction.engine";

/** Translucent themes carry the real colour with zero alpha; a guess must cover what is below. */
function opaque(color: string): string {
  return color.replace(/^rgba\(([^)]*),[^,)]*\)$/, "rgb($1)");
}

function place(node: HTMLElement, style: Partial<CSSStyleDeclaration>, text: string): void {
  Object.assign(node.style, style);
  if (node.textContent !== text) node.textContent = text;
}

export class TerminalPredictionOverlay {
  private layer: HTMLDivElement | null = null;
  private readonly nodes: HTMLDivElement[] = [];

  constructor(private readonly terminal: Terminal) {}

  get visible(): boolean {
    return this.layer !== null && this.layer.style.display !== "none";
  }

  hide(): void {
    if (this.layer) this.layer.style.display = "none";
  }

  render(view: PredictionView | null): void {
    const screen = this.terminal.element?.querySelector<HTMLElement>(".xterm-screen");
    const { buffer, cols, rows, options } = this.terminal;
    const active = buffer.active;
    if (!view || !screen || active.viewportY < active.baseY) return this.hide();
    const width = screen.clientWidth / cols;
    const height = screen.clientHeight / rows;
    if (!(width > 0 && height > 0)) return this.hide();
    if (!this.layer) {
      this.layer = document.createElement("div");
      this.layer.className = "terminal-prediction";
      this.layer.setAttribute("aria-hidden", "true");
      this.layer.style.cssText =
        "position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:10";
    }
    if (this.layer.parentElement !== screen) screen.append(this.layer);
    this.layer.style.display = "";

    const theme = options.theme ?? {};
    const foreground = theme.foreground ?? "#ffffff";
    const background = opaque(theme.background ?? "#000000");
    const cursorColor = theme.cursor ?? foreground;
    let used = 0;
    const draw = (x: number, row: number, text: string, style: Partial<CSSStyleDeclaration>) => {
      let node = this.nodes[used];
      if (!node) {
        node = document.createElement("div");
        this.nodes.push(node);
        this.layer!.append(node);
      }
      used++;
      place(
        node,
        {
          display: "",
          position: "absolute",
          whiteSpace: "pre",
          boxSizing: "border-box",
          left: `${x * width}px`,
          top: `${(row - active.viewportY) * height}px`,
          width: `${width}px`,
          height: `${height}px`,
          lineHeight: `${height}px`,
          fontFamily: options.fontFamily ?? "monospace",
          fontSize: `${options.fontSize ?? 14}px`,
          fontWeight: String(options.fontWeight ?? "normal"),
          color: foreground,
          backgroundColor: background,
          borderBottom: "",
          borderLeft: "",
          ...style,
        },
        text,
      );
    };
    for (const cell of view.cells) draw(cell.x, cell.row, cell.text, {});
    const cursor = view.cursor;
    if (cursor) {
      const under = view.cells.find((cell) => cell.x === cursor.x)?.text ?? "";
      const shape = options.cursorStyle ?? "block";
      if (shape === "block")
        draw(cursor.x, cursor.row, under, {
          color: opaque(theme.cursorAccent ?? background),
          backgroundColor: cursorColor,
        });
      else {
        const line = `${shape === "bar" ? (options.cursorWidth ?? 1) : 2}px solid ${cursorColor}`;
        draw(cursor.x, cursor.row, under, {
          backgroundColor: "transparent",
          ...(shape === "bar" ? { borderLeft: line } : { borderBottom: line }),
        });
      }
    }
    for (let index = used; index < this.nodes.length; index++)
      this.nodes[index]!.style.display = "none";
  }

  dispose(): void {
    this.layer?.remove();
    this.layer = null;
    this.nodes.length = 0;
  }
}

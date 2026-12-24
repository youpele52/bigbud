import { TerminalPredictionEngine, type PredictionScreen } from "./TerminalPrediction.engine";

/** A tiny screen: printable text, "\r", "\n" and "\b", which is all these tests need. */
export class FakeScreen implements PredictionScreen {
  cols = 80;
  cursorX = 0;
  row = 0;
  alternate = false;
  readonly lines: string[] = [""];
  readonly suggestions = new Set<string>();

  print(data: string): void {
    for (const char of data) {
      if (char === "\r") this.cursorX = 0;
      else if (char === "\n") this.lines[++this.row] ??= "";
      else if (char === "\b") this.cursorX--;
      else this.put(this.cursorX++, char);
    }
  }
  put(x: number, char: string, suggestion = false): void {
    const line = (this.lines[this.row] ?? "").padEnd(x, " ");
    this.lines[this.row] = line.slice(0, x) + char + line.slice(x + 1);
    const key = `${x},${this.row}`;
    if (suggestion) this.suggestions.add(key);
    else this.suggestions.delete(key);
  }
  cell(x: number, row: number) {
    return {
      text: this.lines[row]?.[x] ?? "",
      suggestion: this.suggestions.has(`${x},${row}`),
    };
  }
  lineText(row: number): string {
    return (this.lines[row] ?? "").padEnd(this.cursorX, " ").slice(0, this.cursorX);
  }
}

export function predictionHarness(prompt = "$ ") {
  const screen = new FakeScreen();
  screen.print(prompt);
  let time = 1_000;
  const engine = new TerminalPredictionEngine(screen, () => time);
  const advance = (ms: number) => {
    time += ms;
  };
  const type = (...keys: string[]) => {
    for (const key of keys) engine.input(key);
  };
  const receive = (data: string, after = 100) => {
    advance(after);
    screen.print(data);
    engine.output();
  };
  /** Type and have the shell echo after `delay`. */
  const echo = (text: string, delay = 100) => {
    for (const char of text) {
      type(char);
      receive(char, delay);
    }
  };
  const shown = () =>
    engine.view?.cells
      .toSorted((left, right) => left.x - right.x)
      .map((cell) => cell.text || "_")
      .join("") ?? null;
  return { screen, engine, advance, type, receive, echo, shown };
}

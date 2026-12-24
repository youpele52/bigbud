import type {
  SuggestionCell,
  SuggestionMarker,
  SuggestionScreen,
} from "./TerminalSuggestion.screen";

/** Follows its row like an xterm marker; -1 once trimmed or disposed. */
class FakeMarker implements SuggestionMarker {
  constructor(public line: number) {}
  dispose(): void {
    this.line = -1;
  }
}

/** Replaces every key with `move(key)`, dropping those it maps to null. */
function shift<T>(keys: Set<T>, move: (key: T) => T | null): void {
  const moved = [...keys].map(move).filter((key) => key !== null);
  keys.clear();
  for (const key of moved) keys.add(key);
}

/** A writable grid standing in for the xterm buffer. */
export class FakeSuggestionScreen implements SuggestionScreen {
  readonly rows: string[][] = [];
  readonly grey = new Set<string>();
  readonly wrapped = new Set<number>();
  cursorX = 0;
  row = 0;
  alternate = false;
  atBottom = true;
  readonly markers: FakeMarker[] = [];

  constructor(readonly cols = 40) {}

  /** Writes text at the cursor, moving it like an echo; `grey` marks a shell suggestion. */
  write(text: string, options: { grey?: boolean; moveCursor?: boolean } = {}): this {
    let x = this.cursorX;
    let row = this.row;
    for (const char of text) {
      if (x >= this.cols) {
        row++;
        x = 0;
        this.wrapped.add(row);
      }
      (this.rows[row] ??= [])[x] = char;
      if (options.grey) this.grey.add(`${x}:${row}`);
      else this.grey.delete(`${x}:${row}`);
      x++;
    }
    if (options.moveCursor !== false) {
      this.cursorX = x;
      this.row = row;
    }
    return this;
  }

  /** Clears from the cursor to the row end (a shell erasing its suggestion). */
  eraseLine(): this {
    const line = this.rows[this.row] ?? [];
    line.length = Math.min(line.length, this.cursorX);
    return this;
  }

  newline(): this {
    this.row++;
    this.cursorX = 0;
    return this;
  }

  /**
   * Drops the oldest `count` rows, as a full scrollback does when a new row is added: content,
   * markers and the cursor move up, so after a wrap or newline the cursor keeps its row number.
   */
  trim(count: number): this {
    this.rows.splice(0, count);
    shift(this.wrapped, (row) => (row >= count ? row - count : null));
    shift(this.grey, (key) => {
      const [x, row] = key.split(":").map(Number);
      return row! >= count ? `${x}:${row! - count}` : null;
    });
    for (const marker of this.markers)
      if (marker.line >= 0) marker.line = marker.line >= count ? marker.line - count : -1;
    this.row = Math.max(0, this.row - count);
    return this;
  }

  markCursorRow(): SuggestionMarker | null {
    if (this.alternate) return null;
    const marker = new FakeMarker(this.row);
    this.markers.push(marker);
    return marker;
  }

  cell(x: number, row: number): SuggestionCell {
    const text = this.rows[row]?.[x] ?? "";
    return { text, width: 1, suggestion: this.grey.has(`${x}:${row}`) };
  }

  blank(x: number, row: number): boolean {
    const text = this.rows[row]?.[x] ?? "";
    return text === "" || text === " ";
  }

  isWrapped(row: number): boolean {
    return this.wrapped.has(row);
  }

  text(row: number, start: number, end: number): string {
    let text = "";
    for (let x = start; x < end; x++) text += this.rows[row]?.[x] || " ";
    return text;
  }
}

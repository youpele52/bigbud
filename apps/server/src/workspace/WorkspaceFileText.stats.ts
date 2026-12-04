/**
 * One pass over decoded text, piece by piece (E4b): line-ending style, NULs, control
 * characters and the size the text takes as a JSON string in UTF-8 (what the reply puts on
 * the wire). Pieces can split a CRLF or a surrogate pair; the pending half is resolved by the
 * next piece.
 *
 * @module WorkspaceFileText.stats
 */

export type WorkspaceLineEnding = "lf" | "crlf" | "cr" | "mixed" | "none";

export interface TextStats {
  readonly lineEnding: WorkspaceLineEnding;
  readonly hasNul: boolean;
  /** Control characters text files don't contain (tab, LF, VT, FF, CR, ESC, BS excluded). */
  readonly controls: number;
  readonly length: number;
  /** UTF-8 bytes of `JSON.stringify(text)`, without building it. */
  readonly jsonBytes: number;
}

const TEXT_CONTROLS = new Set([0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x1b]);
// Escaped as two characters by JSON.stringify; every other control takes six (`\u00XX`).
const SHORT_ESCAPES = new Set([0x08, 0x09, 0x0a, 0x0c, 0x0d, 0x22, 0x5c]);
/** A lone surrogate is escaped (`\uDXXX`); a pair is one 4-byte character. */
const ESCAPED_SURROGATE_BYTES = 6;

export class TextStatsBuilder {
  private lf = false;
  private crlf = false;
  private cr = false;
  private pendingCr = false;
  private pendingHigh = false;
  private hasNul = false;
  private controls = 0;
  private length = 0;
  /** The two quotes around the string. */
  private jsonBytes = 2;

  feed(piece: string): void {
    this.length += piece.length;
    for (let index = 0; index < piece.length; index += 1) {
      const code = piece.charCodeAt(index);
      if (this.pendingHigh) {
        this.pendingHigh = false;
        // A pair split across pieces is one 4-byte character; a lone high half is escaped.
        if (code >= 0xdc00 && code <= 0xdfff) {
          this.jsonBytes += 4;
          continue;
        }
        this.jsonBytes += ESCAPED_SURROGATE_BYTES;
      }
      if (code >= 0x20 && code !== 0x22 && code !== 0x5c) {
        if (this.pendingCr) this.lineEnd(false);
        if (code === 0x7f) this.controls += 1;
        if (code < 0x80) this.jsonBytes += 1;
        else if (code < 0x800) this.jsonBytes += 2;
        else if (code >= 0xd800 && code <= 0xdfff) index = this.surrogate(piece, index, code);
        else this.jsonBytes += 3;
        continue;
      }
      if (code === 0x0a) {
        this.lineEnd(this.pendingCr);
        this.jsonBytes += 2;
        continue;
      }
      if (this.pendingCr) this.lineEnd(false);
      if (code === 0x0d) this.pendingCr = true;
      if (code === 0) this.hasNul = true;
      if (code < 0x20 && !TEXT_CONTROLS.has(code)) this.controls += 1;
      this.jsonBytes += SHORT_ESCAPES.has(code) ? 2 : 6;
    }
  }

  finish(): TextStats {
    if (this.pendingCr) this.lineEnd(false);
    if (this.pendingHigh) this.jsonBytes += ESCAPED_SURROGATE_BYTES;
    this.pendingHigh = false;
    const kinds = Number(this.lf) + Number(this.crlf) + Number(this.cr);
    return {
      lineEnding:
        kinds > 1 ? "mixed" : this.crlf ? "crlf" : this.lf ? "lf" : this.cr ? "cr" : "none",
      hasNul: this.hasNul,
      controls: this.controls,
      length: this.length,
      jsonBytes: this.jsonBytes,
    };
  }

  /** A line ended: LF (after a pending CR, CRLF) or, with `fromLf` false, a lone CR. */
  private lineEnd(fromLf: boolean): void {
    if (this.pendingCr && fromLf) this.crlf = true;
    else if (this.pendingCr) this.cr = true;
    else this.lf = true;
    this.pendingCr = false;
  }

  /** Counts a surrogate's bytes; returns the index of the last code unit it consumed. */
  private surrogate(piece: string, index: number, code: number): number {
    if (code >= 0xdc00) {
      // Unpaired: a paired low half is consumed with its high half.
      this.jsonBytes += ESCAPED_SURROGATE_BYTES;
      return index;
    }
    if (index + 1 === piece.length) {
      this.pendingHigh = true; // Decided by the next piece.
      return index;
    }
    const next = piece.charCodeAt(index + 1);
    if (next >= 0xdc00 && next <= 0xdfff) {
      this.jsonBytes += 4;
      return index + 1;
    }
    this.jsonBytes += ESCAPED_SURROGATE_BYTES;
    return index;
  }
}

/** Line-ending style of a whole text. */
export function detectLineEnding(text: string): WorkspaceLineEnding {
  const stats = new TextStatsBuilder();
  stats.feed(text);
  return stats.finish().lineEnding;
}

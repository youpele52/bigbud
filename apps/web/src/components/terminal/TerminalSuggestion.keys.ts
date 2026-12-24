/** How command suggestions read a piece of input sent to the PTY. */
export type SuggestionKey =
  /** Text that types characters: one key, or an IME commit. */
  | { readonly kind: "printable"; readonly text: string }
  | { readonly kind: "enter" }
  /** Ctrl-C, Ctrl-D, Ctrl-Z, Ctrl-\: stop or end something; never part of a line. */
  | { readonly kind: "signal" }
  | { readonly kind: "clear" }
  /**
   * Backspace, arrows, Tab, other controls, escape sequences, pastes. `other` is anything that
   * may redraw the line with text that is not the command (Ctrl-R search, Home, word moves).
   */
  | { readonly kind: "edit"; readonly edit: SuggestionEdit };

export type SuggestionEdit = "backspace" | "left" | "right" | "up" | "down" | "tab" | "other";

const SIGNALS = new Set(["\u0003", "\u0004", "\u001a", "\u001c"]);
/** Arrows in normal and application cursor mode. */
const EDITS = new Map<string, SuggestionEdit>([
  ["\u007f", "backspace"],
  ["\b", "backspace"],
  ["\t", "tab"],
  ["\u001b[A", "up"],
  ["\u001bOA", "up"],
  ["\u001b[B", "down"],
  ["\u001bOB", "down"],
  ["\u001b[C", "right"],
  ["\u001bOC", "right"],
  ["\u001b[D", "left"],
  ["\u001bOD", "left"],
]);

export function classifySuggestionKey(data: string): SuggestionKey {
  if (data === "\r" || data === "\n" || data === "\r\n") return { kind: "enter" };
  if (SIGNALS.has(data)) return { kind: "signal" };
  if (data === "\u000c") return { kind: "clear" };
  if (data.length > 0 && isPrintableText(data)) return { kind: "printable", text: data };
  return { kind: "edit", edit: EDITS.get(data) ?? "other" };
}

/** No C0 or C1 controls, no DEL: text a shell inserts as typed. */
export function isPrintableText(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return false;
  }
  return true;
}

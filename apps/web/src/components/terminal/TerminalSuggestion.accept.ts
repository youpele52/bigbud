/**
 * Whether → or Tab accepts the visible ghost. The key reaches the shell unchanged unless a ghost
 * is visible and still matches the screen exactly; acceptance never sends Enter or controls.
 */
import { isPrintableText } from "./TerminalSuggestion.keys";
import type { SuggestionGhost } from "./TerminalSuggestion.overlay";
import { isBlankCell, type SuggestionScreen } from "./TerminalSuggestion.screen";

/** What the ghost was drawn for. */
export interface GhostSnapshot {
  readonly ghost: SuggestionGhost;
  readonly lineText: string;
  readonly alternate: boolean;
}

export type AcceptKeyEvent = Pick<
  KeyboardEvent,
  "type" | "key" | "keyCode" | "isComposing" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey"
>;

/** Plain → or Tab, not composing. */
export function isAcceptKey(event: AcceptKeyEvent): boolean {
  if (event.isComposing || event.keyCode === 229) return false;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  return event.key === "ArrowRight" || event.key === "Tab";
}

/** The text to send, or null when the key must go to the shell. */
export function acceptedSuffix(
  snapshot: GhostSnapshot | null,
  screen: SuggestionScreen,
  currentLineText: string | null,
  ready: { readonly queueIdle: boolean; readonly predictionPending: boolean },
): string | null {
  if (!snapshot || !ready.queueIdle || ready.predictionPending) return null;
  const { ghost } = snapshot;
  if (screen.alternate !== snapshot.alternate || screen.row !== ghost.row) return null;
  if (screen.cursorX !== ghost.x || currentLineText !== snapshot.lineText) return null;
  // The shell drew something under the cursor since: its suggestion wins.
  if (!isBlankCell(screen.cell(ghost.x, ghost.row))) return null;
  return ghost.text && isPrintableText(ghost.text) ? ghost.text : null;
}

/**
 * Screen-mode history capture: at Enter, the line from the anchor to the cursor, trailing blanks
 * trimmed. Style never decides where input ends, so a shell's own suggestion is never recorded.
 */
import { isEligibleTerminalCommand } from "@bigbud/shared/terminalCommandHistory";
import { blankAfter, type SuggestionScreen } from "./TerminalSuggestion.screen";
import type { LineEdits } from "./TerminalSuggestion.tracker";

/**
 * The command to record, or null. Text after the cursor is either the shell's suggestion (in a
 * native pane: ignored, the line ends at the cursor) or input the cursor moved back into (in any
 * other pane: nothing is captured). A line edited with a key that can redraw it as something
 * else (Ctrl-R search, Home, a paste) is never captured, nor a native line after ←, whose cursor
 * may sit inside the input with the rest of it mistaken for the shell's suggestion.
 */
export function capturedCommand(
  screen: SuggestionScreen,
  lineText: string | null,
  native: boolean,
  edits: LineEdits,
): string | null {
  if (lineText === null || screen.alternate) return null;
  if (edits.other || (native && edits.movedLeft)) return null;
  if (!native && !blankAfter(screen, screen.row, screen.cursorX)) return null;
  const command = lineText.trimEnd();
  return isEligibleTerminalCommand(command) ? command : null;
}

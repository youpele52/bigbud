import {
  TERMINAL_COMMAND_AI_MIN_CHARS,
  TERMINAL_COMMAND_MAX_CHARS,
} from "@bigbud/contracts/workspace/terminal.commandSuggestions.ts";

import { isSecretTerminalCommand } from "./terminalCommandRedaction";
import { TERMINAL_CONTROL_CHARACTER } from "./terminalShellMarks";

/**
 * Whether a typed command may be stored in, or shown from, terminal history: one line of
 * 1–`TERMINAL_COMMAND_MAX_CHARS` characters, no control characters, no leading space (the
 * shell convention for "keep this out of history"), and no secret.
 */
export function isEligibleTerminalCommand(text: string): boolean {
  if (text.length < 1 || text.length > TERMINAL_COMMAND_MAX_CHARS) return false;
  if (TERMINAL_CONTROL_CHARACTER.test(text)) return false;
  if (text.startsWith(" ")) return false;
  return !isSecretTerminalCommand(text);
}

/** Whether a typed line has enough non-space characters (code points) to ask a model. */
export function isLongEnoughForAiSuggestion(line: string): boolean {
  return [...line.replace(/\s/gu, "")].length >= TERMINAL_COMMAND_AI_MIN_CHARS;
}

/**
 * "Command suggestions from history" is on. Missing settings, or settings without the field,
 * count as on: the contract's default.
 */
export function isTerminalCommandHistoryEnabled(
  settings: { readonly terminalCommandHistorySuggestions?: boolean | undefined } | undefined,
): boolean {
  return settings?.terminalCommandHistorySuggestions !== false;
}

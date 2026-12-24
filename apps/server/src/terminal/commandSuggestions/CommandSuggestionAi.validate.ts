import { TERMINAL_COMMAND_AI_SUFFIX_MAX_CHARS } from "@bigbud/contracts/workspace/terminal.commandSuggestions.ts";
import { isSecretTerminalCommand } from "@bigbud/shared/terminalCommandRedaction";
import { TERMINAL_CONTROL_CHARACTER } from "@bigbud/shared/terminalShellMarks";

/**
 * The part a model added after the typed line, or null: the answer must be one printable line
 * that starts with the line exactly, adds something, carries no `[redacted]` marker and does
 * not look like a secret.
 */
export function commandSuggestionSuffix(line: string, command: string): string | null {
  if (!command.startsWith(line) || command.length <= line.length) return null;
  const suffix = command.slice(line.length);
  if (suffix.length > TERMINAL_COMMAND_AI_SUFFIX_MAX_CHARS) return null;
  if (TERMINAL_CONTROL_CHARACTER.test(command) || command.includes("[redacted]")) return null;
  if (suffix.trim().length === 0 || isSecretTerminalCommand(command)) return null;
  return suffix;
}

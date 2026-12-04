import { TERMINAL_AGENT_TITLE_MAX_CHARS } from "@bigbud/contracts/workspace/terminal.activity.ts";

/** Display metadata only. Reject excessive or directional/control input rather than rewriting it. */
export function sanitizeTerminalAgentTitle(input: string | undefined): string | undefined {
  if (!input || input.length > TERMINAL_AGENT_TITLE_MAX_CHARS) return undefined;
  if (/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(input)) return undefined;
  return input.trim() || undefined;
}

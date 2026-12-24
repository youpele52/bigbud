import { createHash } from "node:crypto";

/**
 * The key clients cache history under: a hash of the scope, so a client never learns host
 * names it does not already have.
 */
export const commandHistoryScopeKey = (scope: string) =>
  createHash("sha256").update(`bigbud-terminal-command-history:${scope}`).digest("hex");

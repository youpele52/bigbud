/**
 * Finding and cleaning OpenSSH's own output inside an error text.
 *
 * Shared by the server (which moves the output out of its value-free messages into the
 * structured `details.raw`) and the web (which does the same for texts from older servers or
 * provider adapters before showing them).
 *
 * @module sshRawOutput
 */
import { SSH_ERROR_DETAILS_RAW_MAX_LENGTH } from "@bigbud/contracts/server/server.sshErrorDetails";

/** Where OpenSSH's own output starts inside a longer text (start of text, or after a space or colon). */
const RAW_SSH_START =
  /(?:^|(?<=[\s:]))(?:ssh: |kex_exchange_identification: |ssh_exchange_identification: |Host key verification failed|Permission denied \(|Connection (?:closed|reset) by |Connection timed out during banner exchange|Bad owner or permissions on |@{8,}|Warning: Permanently added )/u;
// oxlint-disable-next-line no-control-regex
const ANSI_ESCAPE = /\u001b\[[0-9;?]*[ -/]*[@-~]/gu;
// Control characters except tab and newline (NUL, carriage returns, DEL, C1 controls).
// oxlint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu;

/** OpenSSH output for display: no escapes or control characters, bounded to the contract's limit. */
export function sanitizeSshRawOutput(text: string): string | undefined {
  const clean = text.replace(ANSI_ESCAPE, "").replace(CONTROL_CHARACTERS, "").trim();
  if (clean.length === 0) return undefined;
  return clean.length > SSH_ERROR_DETAILS_RAW_MAX_LENGTH
    ? `${clean.slice(0, SSH_ERROR_DETAILS_RAW_MAX_LENGTH - 1)}…`
    : clean;
}

/**
 * Splits a text at the start of any OpenSSH output: `before` is the text ahead of it (without a
 * trailing colon or space), `raw` the sanitized output. `null` when the text has none.
 */
export function findRawSshOutput(text: string): { before: string; raw: string } | null {
  const match = RAW_SSH_START.exec(text);
  if (!match) return null;
  const raw = sanitizeSshRawOutput(text.slice(match.index));
  if (raw === undefined) return null;
  const before = text
    .slice(0, match.index)
    .trim()
    .replace(/[:\s]+$/u, "");
  return { before, raw };
}

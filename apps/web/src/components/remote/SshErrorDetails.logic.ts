import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails";

import { findRawSshOutput, sanitizeSshRawOutput } from "@bigbud/shared/sshRawOutput";

import { isSshUnreachableMessage } from "./SshSignIn.logic";
import { describeSshTarget, formatSshDestination } from "./SshTargetLine.logic";

/**
 * The rows of an SSH prompt's or failure's "Details" disclosure: the specifics the server keeps
 * out of its value-free message (target, destination, key path, raw OpenSSH output). Pure.
 *
 * @module SshErrorDetails.logic
 */

export interface SshErrorDetailRow {
  readonly label: string;
  readonly value: string;
  /** Multi-line program output, shown preformatted. */
  readonly block: boolean;
}

/**
 * Rows to show, in a fixed order; empty when there is nothing beyond the headline. The target is
 * shown as `user@host[:port]` (never the internal id); an id that is not an SSH target is skipped.
 * `hideTargetOnly` returns nothing when the target row is all there is, for a dialog whose header
 * already names the host; with any other row, every row is kept.
 */
export function sshErrorDetailRows(
  details: SshErrorDetails | null | undefined,
  executionTargetId?: string | null,
  { hideTargetOnly = false }: { readonly hideTargetOnly?: boolean } = {},
): SshErrorDetailRow[] {
  if (!details) return [];
  const rows: SshErrorDetailRow[] = [];
  const target = describeSshTarget(details.target ?? executionTargetId);
  const destination = visibleText(
    details.destination ?? (target ? formatSshDestination(target) : null),
  );
  if (destination) rows.push({ label: "Target", value: destination, block: false });
  const targetRows = rows.length;
  const cause = visibleText(details.cause);
  if (cause) rows.push({ label: "Cause", value: cause, block: false });
  const keyPath = visibleText(details.keyPath);
  if (keyPath) rows.push({ label: "Key", value: keyPath, block: false });
  // Blank or control-only output would render an empty "SSH output" field (and an otherwise
  // empty Details box with just a copy button): sanitize it the way the server does, or drop it.
  const raw = details.raw ? sanitizeSshRawOutput(details.raw) : undefined;
  if (raw) rows.push({ label: "SSH output", value: raw, block: true });
  return hideTargetOnly && rows.length === targetRows ? [] : rows;
}

/** The value with surrounding whitespace removed, or `null` when nothing visible is left. */
function visibleText(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** The rows as plain text for the clipboard. */
export function formatSshErrorDetailsText(rows: readonly SshErrorDetailRow[]): string {
  return rows
    .map((row) => (row.block ? `${row.label}:\n${row.value}` : `${row.label}: ${row.value}`))
    .join("\n");
}

/** The neutral headline for a failure whose only text was OpenSSH's own output. */
export const SSH_RAW_FAILURE_HEADLINE =
  "The SSH connection failed. Open Details for the SSH output.";

/**
 * A text-only SSH failure (an older server, a provider failure detail) as headline plus Details:
 * OpenSSH's own output moves to `raw`. An unreachable host keeps its text, which the headline
 * presenter already words as "Can't reach …". `null` when the text has no OpenSSH output.
 */
export function splitSshErrorText(
  text: string,
  executionTargetId?: string | null,
): { message: string; details: SshErrorDetails } | null {
  const found = findRawSshOutput(text);
  if (!found) return null;
  const target = executionTargetId ? { target: executionTargetId } : {};
  if (isSshUnreachableMessage(text))
    return { message: text, details: { ...target, raw: found.raw } };
  const message = found.before
    ? found.before.endsWith(".")
      ? found.before
      : `${found.before}.`
    : SSH_RAW_FAILURE_HEADLINE;
  return { message, details: { ...target, raw: found.raw } };
}

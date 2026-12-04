import { formatSshDestination, parseSshExecutionTarget } from "./sshExecutionTarget.ts";

/**
 * The host as a user knows it (`user@host`, or the alias), for structured result data only (for
 * example retained shell owners' `hosts`). Never in error text: errors reach traces and logs, so
 * they say `SSH_HOST_PHRASE` and the web names the host. Never an internal id or module name.
 *
 * @module sshHostLabel
 */
export function sshHostLabel(executionTargetId: string | null | undefined): string {
  const target = parseSshExecutionTarget(executionTargetId);
  return target ? formatSshDestination(target) : "the remote host";
}

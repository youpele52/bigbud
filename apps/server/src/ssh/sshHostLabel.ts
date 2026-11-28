import { formatSshDestination, parseSshExecutionTarget } from "./sshExecutionTarget.ts";

/**
 * The host as a user knows it (`user@host`, or the alias), for plain error messages. Never an
 * internal id, owner, lease or module name.
 *
 * @module sshHostLabel
 */
export function sshHostLabel(executionTargetId: string | null | undefined): string {
  const target = parseSshExecutionTarget(executionTargetId);
  return target ? formatSshDestination(target) : "the remote host";
}

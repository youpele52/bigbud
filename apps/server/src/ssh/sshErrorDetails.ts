/**
 * Value-free SSH error texts with their specifics as structured details.
 *
 * Server error messages reach traces and logs, so they never carry the host, user, port, key path,
 * destination or raw OpenSSH output. `sshRpcFailure` turns any SSH failure into the neutral message
 * for an RPC error plus the `ssh` payload (typed reason and details) that only the client receives:
 * Effect traces render a failure from its name and message, never from these fields.
 *
 * @module sshErrorDetails
 */
import type {
  SshErrorDetails,
  SshErrorInfo,
} from "@bigbud/contracts/server/server.sshErrorDetails.ts";
import { findRawSshOutput } from "@bigbud/shared/sshRawOutput";

import { sshOwnerUnreachableCause } from "./sshOwnerErrorMessages.ts";
import { describeRemoteTargetUnavailable, sshOwnerFailureCode } from "./sshTargetUnavailable.ts";

/** The neutral text for an unreachable host (the web names the host in its place). */
export const SSH_UNREACHABLE_MESSAGE =
  "The SSH connection failed. Check that the configured host and port are reachable.";
/** The neutral text for any other failure whose only text was OpenSSH's own output. */
export const SSH_RAW_FAILURE_MESSAGE =
  "The SSH connection failed. Open Details for the SSH output.";
const MAX_CAUSE_DEPTH = 8;

/**
 * Splits a message at the start of any OpenSSH output: the text before it stays (ending in a
 * period), the output becomes `raw`. A message that was only OpenSSH output becomes the neutral
 * unreachable or failure text.
 */
export function splitRawSshOutput(text: string): { message: string; raw?: string } {
  const found = findRawSshOutput(text);
  if (!found) return { message: text };
  const unreachable = describeRemoteTargetUnavailable(text)?.reason === "unreachable";
  const message =
    found.before.length > 0
      ? found.before.endsWith(".")
        ? found.before
        : `${found.before}.`
      : unreachable
        ? SSH_UNREACHABLE_MESSAGE
        : SSH_RAW_FAILURE_MESSAGE;
  return { message, raw: found.raw };
}

const readField = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

/** The typed prompt's own structured details on the `.cause` chain, if any. */
function promptDetailsOf(error: unknown): SshErrorDetails | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current != null; depth++) {
    if (readField(current, "_tag") === "SshTargetAuthRequiredError") {
      const details = readField(current, "details");
      return typeof details === "object" && details !== null
        ? (details as SshErrorDetails)
        : undefined;
    }
    const next = readField(current, "cause");
    if (next === current) break;
    current = next;
  }
  return undefined;
}

/** The first message on the `.cause` chain with OpenSSH output in it. */
function rawOutputOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current != null; depth++) {
    const message = typeof current === "string" ? current : readField(current, "message");
    if (typeof message === "string") {
      const raw = splitRawSshOutput(message).raw;
      if (raw !== undefined) return raw;
    }
    const next = readField(current, "cause");
    if (next === current) break;
    current = next;
  }
  return undefined;
}

/** The typed reason and structured details of an SSH failure, or `undefined` for other errors. */
export function sshErrorInfoOf(error: unknown, target?: string): SshErrorInfo | undefined {
  const described = describeRemoteTargetUnavailable(error);
  const raw = rawOutputOf(error);
  if (described === undefined && raw === undefined) return undefined;
  const prompt = promptDetailsOf(error);
  const ownerCode = sshOwnerFailureCode(error);
  const cause = ownerCode === undefined ? undefined : sshOwnerUnreachableCause(ownerCode);
  const executionTarget = described?.executionTargetId ?? target;
  const details: SshErrorDetails = {
    ...(executionTarget === undefined ? {} : { target: executionTarget }),
    ...prompt,
    ...(raw === undefined ? {} : { raw }),
    ...(cause === undefined ? {} : { cause }),
  };
  return {
    reason: described?.reason ?? "failed",
    ...(described?.authMode === undefined ? {} : { authMode: described.authMode }),
    ...(Object.keys(details).length === 0 ? {} : { details }),
  };
}

/**
 * The RPC error fields for an SSH failure: a value-free `message` (any OpenSSH output moved to
 * `ssh.details.raw`), the `ssh` payload when the failure is an SSH one, and the `cause` to keep.
 * A trace prints the cause chain's messages, so a cause carrying OpenSSH output is replaced by
 * a same-named error with the neutral message.
 */
export function sshRpcFailure(
  cause: unknown,
  fallback: string,
  target?: string,
): { readonly message: string; readonly ssh?: SshErrorInfo; readonly cause: unknown } {
  const text = cause instanceof Error && cause.message.trim() ? cause.message.trim() : fallback;
  const { message } = splitRawSshOutput(text);
  const ssh = sshErrorInfoOf(cause, target);
  const kept =
    ssh?.details?.raw === undefined
      ? cause
      : Object.assign(new Error(message), {
          name: cause instanceof Error ? cause.name : "Error",
        });
  return ssh === undefined ? { message, cause: kept } : { message, ssh, cause: kept };
}

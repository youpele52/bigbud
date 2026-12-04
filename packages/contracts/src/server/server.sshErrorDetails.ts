import { Schema } from "effect";

import { SshHostTrustChallenge } from "./server.sshHostTrust";
import { SshProxyApprovalChallenge } from "./server.sshProxyApproval";

/**
 * Structured specifics of an SSH sign-in prompt or SSH failure.
 *
 * Server error and prompt messages are value-free (they reach traces and logs), so the host,
 * user, port, key path, destination and raw OpenSSH output travel only here, on the RPC error
 * or result payload, for the client to show in a collapsed "Details" disclosure.
 */

/** The sign-in or decision an SSH target waits for (`TurnStartRemoteTargetAuthMode` reuses it). */
export const SshAuthMode = Schema.Literals([
  "password",
  "ssh-key-passphrase",
  "host-trust",
  // U27 step 4: an SSH config command (ProxyCommand or Match exec) awaits approval.
  "proxy-command",
]);
export type SshAuthMode = typeof SshAuthMode.Type;

/** Why an SSH target cannot be used (`TurnStartRemoteTargetFailureReason` reuses it). */
export const SshTargetUnavailableReason = Schema.Literals([
  "auth-required",
  "disconnected",
  "unreachable",
]);
export type SshTargetUnavailableReason = typeof SshTargetUnavailableReason.Type;

/** Upper bound of `raw` (OpenSSH output), after the server strips control characters. */
export const SSH_ERROR_DETAILS_RAW_MAX_LENGTH = 4096;

const DetailText = Schema.String.check(Schema.isMaxLength(2048));

export const SshErrorDetails = Schema.Struct({
  /** The execution target id (or alias) the failure or prompt is about. */
  target: Schema.optional(DetailText),
  /** The SSH destination (`user@host:port`), when it differs from `target`. */
  destination: Schema.optional(DetailText),
  /** The private key that needs its passphrase. */
  keyPath: Schema.optional(Schema.String.check(Schema.isMaxLength(4096))),
  /** Why the host could not be reached (timed out, refused, no route, name not found). */
  cause: Schema.optional(DetailText),
  /** OpenSSH's own output, bounded and without control characters. */
  raw: Schema.optional(Schema.String.check(Schema.isMaxLength(SSH_ERROR_DETAILS_RAW_MAX_LENGTH))),
  /** The host-key decision a `host-trust` prompt waits for. */
  hostTrust: Schema.optional(SshHostTrustChallenge),
  /** The SSH config command a `proxy-command` prompt waits for. */
  proxyApproval: Schema.optional(SshProxyApprovalChallenge),
});
export type SshErrorDetails = typeof SshErrorDetails.Type;

/**
 * The typed reason for logic (never parsed from text): the target waits for a sign-in or
 * decision, the user disconnected it, it cannot be reached, or SSH failed otherwise.
 */
export const SshErrorReason = Schema.Literals([...SshTargetUnavailableReason.literals, "failed"]);
export type SshErrorReason = typeof SshErrorReason.Type;

export const SshErrorInfo = Schema.Struct({
  reason: SshErrorReason,
  /** `auth-required`: the sign-in or decision the target waits for. */
  authMode: Schema.optional(SshAuthMode),
  details: Schema.optional(SshErrorDetails),
});
export type SshErrorInfo = typeof SshErrorInfo.Type;

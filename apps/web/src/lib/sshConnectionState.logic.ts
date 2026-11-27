import type { SshConnectionStateEvent } from "@bigbud/contracts/server/server.sshConnectionState";

import type { RemoteExecutionCheckState } from "../stores/remoteAccess/remoteAccess.store";

/**
 * The server's per-host SSH connection state as the app's one per-host status: the remote
 * access check that the sidebar icon, Settings and thread gates already read. Pure.
 *
 * @module sshConnectionState.logic
 */

export const SSH_RECONNECT_ATTEMPTS = 3;

/** Plain words for the value-free owner code behind a failure state. */
const REASONS: Record<string, string> = {
  transportLost: "The connection to the host was lost.",
  targetHostUnresolved: "The host name could not be resolved.",
  sessionQuota: "The host reached its SSH session limit.",
  heartbeat: "The host stopped answering keep-alive checks.",
  ownerUnavailable: "bigbud's SSH connection service stopped.",
  hostKeyChanged: "The host key changed, so bigbud refused to connect.",
  trustStoreReadOnly: "The SSH known_hosts file is not usable.",
  credentialAttemptsExhausted: "Too many incorrect password attempts.",
  configUnsupported: "The SSH settings for this host are unsupported.",
  routeUnavailable: "The SSH route for this host is unavailable.",
  directiveRefused: "The SSH config for this host uses a directive bigbud cannot run.",
  trustRequired: "The host key needs your approval.",
  proxyCommandApprovalRequired: "The SSH config command for this host needs your approval.",
  proxyCommandChanged: "A command in this host's SSH config changed and needs your approval again.",
  connectionTimedOut: "The host did not answer in time.",
  credentialRejected: "The password or passphrase was not accepted.",
  keyboardInteractiveUnsupported: "This host only offers a login method bigbud does not support.",
  reprobeFailed: "The host could not be checked after bigbud's SSH service restarted.",
};

export function sshConnectionReasonText(reason: string | undefined): string {
  // `targetRefused:<why>`: the host's SSH settings could not be used (value-free detail).
  if (reason?.startsWith("targetRefused:"))
    return "The SSH settings for this host could not be used. Review the host and try again.";
  return (reason && REASONS[reason]) || "The SSH connection is unavailable.";
}

export interface SshConnectionCheck {
  readonly check: Omit<RemoteExecutionCheckState, "updatedAt">;
  /** `true` marks the host verified, `false` clears it, `undefined` leaves it. */
  readonly verified: boolean | undefined;
}

const check = (
  status: RemoteExecutionCheckState["status"],
  message: string,
): Omit<RemoteExecutionCheckState, "updatedAt"> => ({
  status,
  message,
  tip: null,
  authMode: null,
  promptLabel: null,
});

export function sshConnectionCheck(event: SshConnectionStateEvent): SshConnectionCheck {
  switch (event.phase) {
    case "connected":
      return { check: check("verified", "Connected."), verified: true };
    case "connecting":
      return { check: check("checking", "Connecting…"), verified: undefined };
    case "reconnecting":
      return {
        check: check(
          "checking",
          event.reason === "ownerUnavailable"
            ? "Restarting the SSH connection…"
            : `Reconnecting… (attempt ${event.attempt ?? 1} of ${SSH_RECONNECT_ATTEMPTS})`,
        ),
        verified: false,
      };
    case "heartbeatMissed":
      return {
        check: check(
          "checking",
          `The connection is unstable (${event.missedHeartbeats ?? 1} missed keep-alive checks).`,
        ),
        verified: undefined,
      };
    case "needsCredential":
      return { check: check("auth_required", "Sign in to continue."), verified: false };
    case "disconnected":
      return {
        check: check("error", `${sshConnectionReasonText(event.reason)} Reconnect to continue.`),
        verified: false,
      };
  }
}

/** One toast per host and reason while the host stays in that failure state. */
export function sshConnectionToastKey(event: SshConnectionStateEvent): string | null {
  if (event.phase !== "disconnected" && event.phase !== "needsCredential") return null;
  // A user Disconnect is the user's own action: no toast.
  if (event.reason === "targetDisconnected") return null;
  return `${event.executionTargetId}|${event.phase}|${event.reason ?? ""}`;
}

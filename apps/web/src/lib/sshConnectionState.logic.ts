import type { SshConnectionStateEvent } from "@bigbud/contracts/server/server.sshConnectionState";

import type { RemoteExecutionCheckState } from "../stores/remoteAccess/remoteAccess.store";
import { getSshAuthPrompt } from "./ssh";
import { sshPromptInfo } from "./ssh.errorInfo";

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
  // The host could not be reached at all (connect phase): say why, and what to check.
  targetUnreachableTimedOut:
    "The connection timed out. Check your VPN or network connection, then retry.",
  targetUnreachableRefused:
    "The host refused the connection. Check your VPN or network connection, then retry.",
  targetUnreachableNoRoute:
    "There is no network route to the host. Check your VPN or network connection, then retry.",
  jumpHostUnreachable:
    "A jump host on the way could not be reached. Check your VPN or network connection, then retry.",
  sessionQuota: "The host reached its SSH session limit.",
  ownerCapacity: "bigbud's SSH connection service is at capacity for all hosts.",
  ownerBusy: "bigbud's SSH connection service was busy and could not check the host.",
  heartbeat: "The host stopped answering keep-alive checks.",
  ownerUnavailable:
    "bigbud's SSH connection service isn't running; bigbud keeps trying to start it.",
  hostKeyChanged: "The host key changed, so bigbud refused to connect.",
  trustStoreReadOnly: "The SSH known_hosts file is not usable.",
  credentialAttemptsExhausted: "Too many incorrect password attempts.",
  configUnsupported: "The SSH settings for this host are unsupported.",
  routeUnavailable:
    "The SSH route to this host is unavailable (a jump host refused to forward the connection, or the route helper is unusable).",
  directiveRefused: "The SSH config for this host uses a directive bigbud cannot run.",
  trustRequired: "The host key needs your approval.",
  proxyCommandApprovalRequired: "The SSH config command for this host needs your approval.",
  proxyCommandChanged: "A command in this host's SSH config changed and needs your approval again.",
  connectionTimedOut: "The host did not answer in time.",
  credentialRejected: "The password or passphrase was not accepted.",
  keyboardInteractiveUnsupported: "This host only offers a login method bigbud does not support.",
  reprobeFailed: "The host could not be checked after bigbud's SSH service restarted.",
  // The owner fenced the host: a terminal start whose process it could not confirm.
  outcomeUnknown: "A terminal on this host did not start cleanly and may still be running.",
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
    case "needsCredential": {
      // The prompt's structured details (else its own text, from older servers) name its kind
      // and label, so the access gate can open the right sign-in (password, passphrase, host
      // trust or command approval) directly.
      const prompt =
        event.prompt === undefined
          ? null
          : getSshAuthPrompt(event.prompt, sshPromptInfo(event.prompt, event.promptDetails));
      return {
        check: {
          ...check("auth_required", "Sign in to continue."),
          ...(prompt
            ? { authMode: prompt.mode, promptLabel: prompt.label, details: prompt.details }
            : {}),
        },
        verified: false,
      };
    }
    case "disconnected":
      return {
        check: check("error", `${sshConnectionReasonText(event.reason)} Reconnect to continue.`),
        verified: false,
      };
  }
}

const UNREACHABLE_REASONS: ReadonlySet<string> = new Set([
  "targetUnreachableTimedOut",
  "targetUnreachableRefused",
  "targetUnreachableNoRoute",
]);

/** A disconnected host's toast title: `Can't reach <host>` when it could not be reached at all. */
export function sshConnectionToastTitle(event: SshConnectionStateEvent, host: string): string {
  if (event.reason === "jumpHostUnreachable") return `Can't reach the jump host for ${host}`;
  return event.reason !== undefined && UNREACHABLE_REASONS.has(event.reason)
    ? `Can't reach ${host}`
    : `${host} is disconnected`;
}

/** One toast per host and reason while the host stays in that failure state. */
export function sshConnectionToastKey(event: SshConnectionStateEvent): string | null {
  if (event.phase !== "disconnected" && event.phase !== "needsCredential") return null;
  // A user Disconnect is the user's own action: no toast.
  if (event.reason === "targetDisconnected") return null;
  return `${event.executionTargetId}|${event.phase}|${event.reason ?? ""}`;
}

/**
 * A state that names its own prompt (mode and label) shows that prompt, even when another one
 * was shown before; a state that names none keeps the sign-in already in progress.
 */
export function keepSignInPrompt(
  phase: SshConnectionStateEvent["phase"],
  previous: Omit<RemoteExecutionCheckState, "updatedAt"> | undefined,
  check: Omit<RemoteExecutionCheckState, "updatedAt">,
): Omit<RemoteExecutionCheckState, "updatedAt"> {
  if (phase !== "needsCredential" || previous?.status !== "auth_required") return check;
  // The state's own prompt is the current one (a trust prompt may become a password prompt);
  // the shown prompt is kept, mode and label together, only when the state names none.
  if (check.authMode !== null && check.authMode !== undefined) return check;
  return {
    ...check,
    authMode: previous.authMode,
    promptLabel: previous.promptLabel,
    details: previous.details ?? null,
  };
}

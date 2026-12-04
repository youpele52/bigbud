import { SSH_HOST_PHRASE } from "@bigbud/contracts/constants/sshHost.constant.ts";

import type { SshOwnerClientOwnerErrorCode } from "./sshOwnerClient.codec.wire.ts";

/**
 * Plain-language text for every SSH owner error code.
 *
 * This is the single source for what a user reads when an SSH owner request fails:
 * `SshOwnerClientOwnerError.message` and `ownerFailure` both use it, so no surface shows
 * an internal code or module name. The typed `code` stays on the error for logic and
 * diagnostics. Some texts are matched by the web client (`SshSignIn.logic.ts`
 * unreachable and host-key patterns); keep those exact.
 *
 * @module sshOwnerErrorMessages
 */
/** The headline for a host that could not be reached at all (the web names the host). */
export const SSH_UNREACHABLE_HOST_MESSAGE = `Can't reach ${SSH_HOST_PHRASE}. Check your VPN or network connection, then retry.`;

/** The headline for a jump host on the way that could not be reached (never the host itself). */
export const SSH_UNREACHABLE_JUMP_HOST_MESSAGE = `Can't reach the jump host for ${SSH_HOST_PHRASE}. Check your VPN or network connection, then retry.`;

const messages: Partial<Record<SshOwnerClientOwnerErrorCode, string>> = {
  ownerUnavailable:
    "The SSH connection service isn't running. bigbud keeps trying to start it; retry in a moment, or restart bigbud if this persists.",
  connectionLostNotRetried:
    "The SSH connection dropped during this action and it was not run again, to avoid doing it twice. Check the result, then retry if needed.",
  connectionTimedOut:
    "The SSH connection did not become ready in time. Retry, or reconnect the workspace.",
  ownerBusy: "The SSH connection is busy with other work. Retry in a moment.",
  operationDenied: "The SSH connection refused this action. Retry it, or reconnect the workspace.",
  invalidOperands:
    "This request does not match the workspace's SSH connection. Reconnect the workspace and retry.",
  targetDisconnected: "This SSH workspace is disconnected. Connect it to continue.",
  targetMismatch:
    "This request does not match the workspace's SSH connection. Reconnect the workspace and retry.",
  targetUnknown: "bigbud does not know this SSH host yet. Reconnect the workspace and retry.",
  targetHostUnresolved: "The SSH host name could not be resolved. Check the host name and network.",
  // One headline for every connect-phase cause; the cause itself goes to Details.
  targetUnreachableTimedOut: SSH_UNREACHABLE_HOST_MESSAGE,
  targetUnreachableRefused: SSH_UNREACHABLE_HOST_MESSAGE,
  targetUnreachableNoRoute: SSH_UNREACHABLE_HOST_MESSAGE,
  jumpHostUnreachable: SSH_UNREACHABLE_JUMP_HOST_MESSAGE,
  workspacePathDenied:
    "The remote host refused this workspace folder: it is missing, the SSH user cannot open it, or it is reached through a symlink.",
  workspaceReadFailed: "The remote file could not be read.",
  workspaceFileTooLarge: "The remote file is too large to open here.",
  workspaceWriteFailed: "The remote file could not be saved.",
  terminalShellUnavailable:
    "The selected shell is not available on the remote host. Choose another shell in Settings.",
  terminalLimit:
    "This host already has as many terminals open as bigbud allows. A host that signs in with a password or key passphrase, or through a jump host, shares one connection between its terminals, shells and agents, so it allows fewer. Close a terminal to open another.",
  paneUnrecoverable: "This remote terminal ended and cannot be restored. Open a new terminal.",
  shellTimedOut: "The remote command did not finish in time.",
  shellCancelled: "The remote command was cancelled.",
  providerExecutableUnavailable:
    "The provider is not installed or not executable on the remote host.",
  configUnsupported:
    "The SSH settings for this alias are unsupported or changed. Review the alias configuration before retrying.",
  routeUnavailable:
    "The SSH route to this host could not be used: a jump host refused to forward the connection (check AllowTcpForwarding and PermitOpen on it), or the route helper is missing, substituted or not qualified.",
  trustRequired: "SSH host trust is not yet established. Retry to check the host key.",
  hostKeyChanged: "The SSH host key changed, so bigbud refused to connect.",
  trustStoreReadOnly:
    "The SSH known_hosts file or its folder is unusable: it must be owned by you and not writable by other users (for example `chmod go-w ~/.ssh`).",
  authRequired:
    "The SSH server did not accept the configured identity. Check the login and key for this alias.",
  keyboardInteractiveUnsupported:
    "This host only offers keyboard-interactive login, which is not supported. Use SSH key authentication.",
  ownerRetirementUnverified:
    "bigbud could not verify that its previous SSH connection service has stopped. Quit bigbud and check the retirement record; use the explicit recovery command only when the recorded process is provably gone or its PID is provably reused.",
  windowsPasswordUnsupported: "Use an SSH key for this host.",
  credentialRequired:
    "This SSH target needs its password or key passphrase. Enter it in the app before retrying.",
  credentialRejected: "The SSH password or key passphrase was not accepted.",
  credentialAttemptsExhausted:
    "Too many incorrect SSH password or passphrase attempts. Disconnect and reconnect the target before trying again.",
  targetConnecting: "The SSH connection to this host is still being set up. Retry in a moment.",
  ownerCapacity:
    "bigbud's SSH connection service is handling as much work as it can right now. It retries automatically; if this keeps happening, close some terminals or panels.",
  sessionQuota:
    "The SSH server reached its session limit. Close another SSH session for this host and retry.",
  transportLost:
    "The SSH connection failed. Check that the configured host and port are reachable.",
  listFailed: "Failed to list remote folders.",
  listTimedOut: "The remote folder listing timed out.",
  listPathUnavailable: "The remote folder is unavailable.",
  listInvalidOutput: "bigbud's SSH connection service received an invalid remote folder listing.",
  listCancelled: "The remote folder listing was cancelled.",
  healthCancelled: "The SSH health check was cancelled.",
  staleGeneration: "The SSH connection to this host changed. Retry the operation.",
  keyboardInteractivePromptExpired:
    "The SSH login prompt was not answered in time. Start the login again.",
  keyboardInteractivePromptLimit:
    "The SSH server asked for more login prompts than bigbud allows. The login was stopped.",
  proxyCommandApprovalRequired:
    "The SSH config for this host runs a command (ProxyCommand or Match exec) that needs your approval first.",
  proxyCommandChanged:
    "A command this host's SSH config runs (ProxyCommand or Match exec) changed since it was approved. Review and approve it again.",
  directiveRefused:
    "The SSH config for this host uses a directive bigbud cannot run safely. Remove it for this host.",
  ownerArtifactMismatch:
    "The running SSH connection service belongs to another bigbud installation or build and was not used. bigbud starts its own; if SSH stays unavailable, quit the other bigbud and retry.",
  storageUnavailable: "bigbud's SSH connection service could not read its saved connection state.",
  workspaceHostToolUnavailable:
    "The remote host is missing a program this action needs (python3 at /usr/bin/python3). Nothing was changed. Install python3 on the host and retry.",
  outcomeUnknown:
    "bigbud's SSH connection service could not confirm whether this action finished. It was not retried.",
  versionIncompatible:
    "bigbud's SSH connection service is a different version than this app. Restart bigbud.",
  protocolError: "bigbud's SSH connection service returned an invalid response.",
};

export const SSH_OWNER_GENERIC_ERROR_MESSAGE =
  "The SSH connection could not complete this request.";

/** The user-facing text for `code`; never the code itself. */
export function sshOwnerErrorMessage(code: SshOwnerClientOwnerErrorCode): string {
  return messages[code] ?? SSH_OWNER_GENERIC_ERROR_MESSAGE;
}

/** Host-side folder refusals, worded as the named host's own answer. */
const hostMessages: Partial<Record<SshOwnerClientOwnerErrorCode, (host: string) => string>> = {
  workspacePathDenied: (host) =>
    `${host.charAt(0).toUpperCase()}${host.slice(1)} refused this workspace folder: it is missing, the SSH user cannot open it, or it is reached through a symlink.`,
  listPathUnavailable: (host) =>
    `The folder is unavailable on ${host}: it is missing or the SSH user cannot open it.`,
};

/** The text for a host-side folder refusal (`host` is `SSH_HOST_PHRASE`; the web names it), else undefined. */
export function sshOwnerHostErrorMessage(
  code: SshOwnerClientOwnerErrorCode,
  host: string,
): string | undefined {
  return hostMessages[code]?.(host);
}

/** Whether `code` has its own text (rather than the generic fallback). */
export function hasSshOwnerErrorMessage(code: SshOwnerClientOwnerErrorCode): boolean {
  return Object.hasOwn(messages, code);
}

/** Why the host could not be reached, for the failure's Details (never in the headline or logs). */
const unreachableCauses: Partial<Record<SshOwnerClientOwnerErrorCode, string>> = {
  targetUnreachableTimedOut: "Connection timed out (the host did not answer)",
  targetUnreachableRefused: "Connection refused (nothing accepted the connection on the SSH port)",
  targetUnreachableNoRoute: "No route to host (the network has no path to it)",
  targetHostUnresolved: "Host name not found",
  jumpHostUnreachable:
    "A jump host on the way (ProxyJump or ProxyCommand) could not be reached, or could not reach the next hop",
};

/** The Details cause of an unreachable-host `code`, else undefined. */
export function sshOwnerUnreachableCause(code: string): string | undefined {
  return Object.hasOwn(unreachableCauses, code)
    ? unreachableCauses[code as SshOwnerClientOwnerErrorCode]
    : undefined;
}

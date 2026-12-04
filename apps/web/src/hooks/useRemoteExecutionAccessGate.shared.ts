import { type AppCheckStatus } from "../lib/checkStatus";
import type { ServerVerifyExecutionTargetResult } from "@bigbud/contracts/server/server";
import type {
  SshErrorDetails,
  SshErrorInfo,
} from "@bigbud/contracts/server/server.sshErrorDetails";
import { getSshAuthPrompt } from "../lib/ssh";
import { splitSshErrorText } from "../components/remote/SshErrorDetails.logic";
import type { RemoteExecutionAuthMode } from "../stores/remoteAccess/remoteAccess.store";

export const REMOTE_EXECUTION_FOREGROUND_TIMEOUT_MS = 5_000;
export const REMOTE_EXECUTION_BACKGROUND_TOAST_INTERVAL_MS = 120_000;

export interface RemoteExecutionCheckStatus {
  readonly status: AppCheckStatus;
  readonly message: string;
  readonly tip: string | null;
  readonly authMode: RemoteExecutionAuthMode | null;
  readonly promptLabel: string | null;
  /** The server's structured specifics, shown in a collapsed "Details" disclosure. */
  readonly details?: SshErrorDetails | null;
}

export function getRemoteAgentAccessError(
  remoteAgent: ServerVerifyExecutionTargetResult["remoteAgent"],
): string | null {
  if (remoteAgent?.status === "install-required") {
    return "The bigbud remote agent is not installed. Edit the remote workspace to review and approve installation.";
  }
  if (remoteAgent?.status === "upgrade-required") {
    return `The bigbud remote agent must be upgraded from ${remoteAgent.currentVersion} to ${remoteAgent.targetVersion}. Edit the remote workspace to review and approve the upgrade.`;
  }
  return null;
}

export function resolveRemoteExecutionCheckingStatus(): RemoteExecutionCheckStatus {
  return {
    status: "checking",
    message: "Checking remote access. bigbud will keep checking in the background.",
    tip: "You can keep working while the remote connection check finishes.",
    authMode: null,
    promptLabel: null,
  };
}

export function resolveRemoteExecutionVerifiedStatus(): RemoteExecutionCheckStatus {
  return {
    status: "verified",
    message: "Remote access verified.",
    tip: null,
    authMode: null,
    promptLabel: null,
  };
}

function resolveRemoteExecutionErrorTip(errorMessage: string): string {
  if (/timed out/i.test(errorMessage)) {
    return "Check that the host is reachable, SSH is responsive, and the remote path exists.";
  }
  if (/not found/i.test(errorMessage) || /enoent/i.test(errorMessage)) {
    return "Check that the required SSH or system binary is installed and available on this machine.";
  }
  if (/offline/i.test(errorMessage) || /unreachable/i.test(errorMessage)) {
    return "Reconnect the machine to the network or VPN, then try again.";
  }
  return "Check the remote host, SSH credentials, and network reachability, then try again.";
}

/**
 * A failed check: a sign-in prompt when the error asks for one (its structured `ssh` payload
 * first, the text as a fallback for older servers), else an error with the payload's details.
 */
export function resolveRemoteExecutionFailureStatus(
  errorMessage: string,
  info?: SshErrorInfo | null,
): RemoteExecutionCheckStatus {
  const prompt = getSshAuthPrompt(errorMessage, info);
  if (prompt) {
    return {
      status: "auth_required",
      message:
        prompt.mode === "host-trust"
          ? "SSH server identity confirmation is required."
          : prompt.mode === "proxy-command"
            ? "An SSH config command needs your approval."
            : errorMessage,
      tip:
        prompt.mode === "host-trust"
          ? "Verify and approve the server fingerprint to continue."
          : prompt.mode === "proxy-command"
            ? "Review the command, executable and digest, then approve it to continue."
            : prompt.mode === "password"
              ? "Enter the SSH password to finish verifying remote access."
              : "Enter the SSH key passphrase to finish verifying remote access.",
      authMode: prompt.mode,
      promptLabel: prompt.label,
      details: prompt.details,
    };
  }

  // Older servers put OpenSSH's own output in the text: show it under Details instead.
  const fromText = info ? null : splitSshErrorText(errorMessage);
  return {
    status: "error",
    message: fromText?.message ?? errorMessage,
    tip: resolveRemoteExecutionErrorTip(errorMessage),
    authMode: null,
    promptLabel: null,
    details: info?.details ?? fromText?.details ?? null,
  };
}

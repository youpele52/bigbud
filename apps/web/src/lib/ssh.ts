import { Schema } from "effect";
import type {
  SshErrorDetails,
  SshErrorInfo,
} from "@bigbud/contracts/server/server.sshErrorDetails";
import { SshHostTrustChallenge } from "@bigbud/contracts/server/server.sshHostTrust";

import { sshAuthModeFromText } from "./ssh.errorInfo";
import { getSshProxyApprovalChallenge } from "./ssh.proxyApproval";

export type SshAuthMode = "password" | "ssh-key-passphrase" | "host-trust" | "proxy-command";

/** Host trust and a config-command approval are decisions, never a typed secret. */
export const sshAuthModeNeedsSecret = (mode: SshAuthMode | null | undefined) =>
  mode !== "host-trust" && mode !== "proxy-command";

export function getPassphraseProtectedSshKeyPath(
  errorMessage: string | null | undefined,
): string | null {
  if (!errorMessage) {
    return null;
  }

  const match = /^SSH key '(.+)' requires a passphrase\./.exec(errorMessage.trim());
  return match?.[1] ?? null;
}

export function getPasswordProtectedSshTargetLabel(
  errorMessage: string | null | undefined,
): string | null {
  if (!errorMessage) {
    return null;
  }

  const normalized = errorMessage.trim();
  const requiredMatch =
    /^SSH password is required for (.+)\. Re-enter it before using this target\./.exec(normalized);
  if (requiredMatch?.[1]) return requiredMatch[1];

  const incorrectMatch = /^Incorrect password for (.+)\.$/.exec(normalized);
  return incorrectMatch?.[1] ?? null;
}

export function getSshAuthFailureToastTitle(authMode: SshAuthMode): string {
  if (authMode === "host-trust") return "SSH server verification failed";
  if (authMode === "proxy-command") return "SSH command approval failed";
  return authMode === "password" ? "SSH login failed" : "SSH key unlock failed";
}

/** U3: Windows ships key-only, so this is guidance, never a credential prompt. */
export const SSH_WINDOWS_PASSWORD_UNSUPPORTED_COPY = "Use an SSH key for this host.";

/** W1.3/S1: the previous owner's process could not be verified. */
export const SSH_OWNER_RETIREMENT_UNVERIFIED_COPY =
  "The previous SSH owner's process could not be verified. Stop bigbud and run `bigbud-ssh-owner --retirement-recover --lock <stateDir>/backend.lock --record <name>` only when the recorded process is provably gone or its PID is provably reused.";

/** W3.6: Build A was not drained, so Build B fences SSH while local work continues. */
export const SSH_LEGACY_ENTRY_FENCED_COPY =
  "This backend cannot use SSH yet because the previous version did not record a completed drain. Local work continues; drain the identified SSH panes to continue.";

/** Typed ownership refusals that are not credential prompts. */
export function getSshOwnershipMessage(code: unknown): string | null {
  switch (code) {
    case "sshOwnerRetirementUnverified":
      return SSH_OWNER_RETIREMENT_UNVERIFIED_COPY;
    case "legacyEntryFenced":
      return SSH_LEGACY_ENTRY_FENCED_COPY;
    default:
      return null;
  }
}

/** Typed credential-capability refusals, which must never open a prompt. */
export function getSshUnsupportedCredentialMessage(code: unknown): string | null {
  switch (code) {
    case "sshWindowsPasswordUnsupported":
      return SSH_WINDOWS_PASSWORD_UNSUPPORTED_COPY;
    case "sshKeyboardInteractiveUnsupported":
      return "This host only offers keyboard-interactive login, which is not supported. Use SSH key authentication.";
    case "sshSessionQuota":
      return "The SSH server reached its session limit. Close another SSH session for this host and retry.";
    default:
      return null;
  }
}

/**
 * The host-key decision a prompt waits for: its structured detail, else (older servers) the
 * challenge JSON appended to the prompt text.
 */
export function getSshHostTrustChallenge(
  message: string | null | undefined,
  details?: SshErrorDetails | null,
): SshHostTrustChallenge | null {
  if (details?.hostTrust) return details.hostTrust;
  const prefix = "SSH host trust is required: ";
  if (!message?.startsWith(prefix)) return null;
  try {
    return Schema.decodeUnknownSync(SshHostTrustChallenge)(
      JSON.parse(message.slice(prefix.length)),
    );
  } catch {
    return null;
  }
}

/**
 * A sign-in prompt: its kind, its label (the key path for a passphrase, the destination for a
 * password, the prompt text for a decision) and its structured details, when the server sent them.
 */
export interface SshAuthPrompt {
  readonly mode: SshAuthMode;
  readonly label: string;
  readonly details: SshErrorDetails | null;
}

/**
 * The sign-in prompt an SSH failure asks for. The structured `info` (typed reason, auth mode and
 * details) wins; the message text is parsed only as a fallback for older servers. A decision
 * (host trust, command approval) without its challenge cannot be shown, so it is no prompt.
 */
export function getSshAuthPrompt(
  message: string,
  info?: SshErrorInfo | null,
): SshAuthPrompt | null {
  const details = info?.details ?? null;
  const mode =
    (info?.reason === "auth-required" ? info.authMode : undefined) ?? sshAuthModeFromText(message);
  switch (mode) {
    case "host-trust":
      return getSshHostTrustChallenge(message, details) ? { mode, label: message, details } : null;
    case "proxy-command":
      return getSshProxyApprovalChallenge(message, details)
        ? { mode, label: message, details }
        : null;
    case "ssh-key-passphrase":
      return {
        mode,
        label: details?.keyPath ?? getPassphraseProtectedSshKeyPath(message) ?? message,
        details,
      };
    case "password":
      return {
        mode,
        label:
          details?.destination ??
          details?.target ??
          getPasswordProtectedSshTargetLabel(message) ??
          message,
        details,
      };
    default:
      return null;
  }
}

/** The key a passphrase prompt unlocks, or `null` when only a value-free text named it. */
export function getSshPromptKeyPath(
  label: string | null | undefined,
  details?: SshErrorDetails | null,
): string | null {
  if (details?.keyPath) return details.keyPath;
  if (!label || sshAuthModeFromText(label) !== null) return null;
  return label;
}

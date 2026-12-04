import type { TurnStartRemoteTargetAuthMode } from "@bigbud/contracts/orchestration/orchestration.turnFailure.ts";
import {
  type SshErrorDetails,
  SshErrorInfo,
} from "@bigbud/contracts/server/server.sshErrorDetails";
import { Option, Schema } from "effect";

/**
 * The structured side of an SSH failure or sign-in prompt.
 *
 * The server keeps its messages value-free and sends the typed reason, auth mode and specifics
 * (target, key path, challenge, raw OpenSSH output) as an `ssh` field on the RPC error. Logic
 * reads that first; the text parsers in `ssh.ts` remain only for older servers and for texts that
 * lost their payload (a provider failure detail).
 *
 * @module ssh.errorInfo
 */

const decodeInfo = Schema.decodeUnknownOption(SshErrorInfo);

/** The `ssh` payload of an RPC error, when the server sent a valid one. */
export function readSshErrorInfo(error: unknown): SshErrorInfo | null {
  if (typeof error !== "object" || error === null) return null;
  const ssh = (error as { readonly ssh?: unknown }).ssh;
  return ssh === undefined ? null : Option.getOrNull(decodeInfo(ssh));
}

/** The specifics (target, key path, raw OpenSSH output) of an RPC error's `ssh` payload. */
export function readSshErrorDetails(error: unknown): SshErrorDetails | null {
  return readSshErrorInfo(error)?.details ?? null;
}

/** A connection state's `needsCredential` prompt details as the same structured payload. */
export function sshPromptInfo(
  prompt: string,
  details: SshErrorDetails | undefined,
): SshErrorInfo | null {
  const authMode = sshAuthModeOf(prompt, details ?? null);
  if (!authMode) return null;
  return { reason: "auth-required", authMode, ...(details ? { details } : {}) };
}

/** The prompt kind its structured details imply, else the one its text names. */
export function sshAuthModeOf(
  text: string,
  details: SshErrorDetails | null,
): TurnStartRemoteTargetAuthMode | null {
  if (details?.hostTrust) return "host-trust";
  if (details?.proxyApproval) return "proxy-command";
  if (details?.keyPath) return "ssh-key-passphrase";
  return sshAuthModeFromText(text);
}

const PASSWORD_TEXT =
  /^(?:SSH password is required for .+\. Re-enter it|Incorrect password for .+\.$)/u;
const KEY_TEXT = /^SSH key (?:'.+'|for this SSH host) requires a passphrase\./u;

/**
 * The prompt kind a server text names: the value-free texts of current servers and the
 * value-carrying ones of older servers (key path, destination or challenge JSON in the text).
 */
export function sshAuthModeFromText(text: string): TurnStartRemoteTargetAuthMode | null {
  const trimmed = text.trim();
  if (trimmed.startsWith("SSH host trust is required")) return "host-trust";
  if (trimmed.startsWith("SSH command approval is required")) return "proxy-command";
  if (KEY_TEXT.test(trimmed)) return "ssh-key-passphrase";
  return PASSWORD_TEXT.test(trimmed) ? "password" : null;
}

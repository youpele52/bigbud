/**
 * Typed "the SSH target cannot be used right now" errors and their detection.
 *
 * A dead SSH transport (password session expired, key not loaded in ssh-agent, unknown host key,
 * user Disconnect, unreachable host) is not a dead provider session: the same provider session
 * works again once the target is reachable. Turn-start classification uses
 * `describeRemoteTargetUnavailable` so these failures are never auto-recovered or auto-forked.
 *
 * Message texts are value-free (they reach traces and logs): they name "this SSH host", never the
 * host, user, port, key path or a challenge. The specifics travel as structured `details` on the
 * typed error, which the RPC error payload carries to the web (`apps/web/src/lib/ssh.ts` reads them
 * first and parses these texts only as a fallback). The builders here are the single source for
 * both the thrown text and the fallback text detection used when an adapter flattens the cause
 * into a string.
 *
 * @module sshTargetUnavailable
 */
import { SSH_HOST_PHRASE } from "@bigbud/contracts/constants/sshHost.constant.ts";
import type {
  TurnStartRemoteTargetAuthMode,
  TurnStartRemoteTargetFailure,
} from "@bigbud/contracts/orchestration/orchestration.turnFailure.ts";
import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails.ts";

import {
  REMOTE_TARGET_DISCONNECTED_CODE,
  REMOTE_TARGET_DISCONNECTED_MESSAGE,
} from "./sshTargetDisconnects.ts";

const SSH_PASSWORD_REQUIRED_PREFIX = "SSH password is required for ";
const SSH_PASSWORD_REQUIRED_SUFFIX = ". Re-enter it before using this target.";
export const SSH_PASSWORD_AUTH_REQUIRED_MESSAGE =
  "SSH password authentication is required before using this target.";
/** Older servers named the key: `SSH key '<path>' requires a passphrase.` */
const SSH_KEY_PASSPHRASE_PREFIX = "SSH key '";
const SSH_KEY_PASSPHRASE_MARKER = "' requires a passphrase.";
export const SSH_KEY_PASSPHRASE_REQUIRED_MESSAGE = `SSH key for ${SSH_HOST_PHRASE} requires a passphrase. Enter it to unlock this target.`;
/** Older servers appended the challenge JSON to this prefix. */
export const SSH_HOST_TRUST_REQUIRED_PREFIX = "SSH host trust is required: ";
export const SSH_HOST_TRUST_REQUIRED_MESSAGE = `SSH host trust is required for ${SSH_HOST_PHRASE}. Verify the server fingerprint to continue.`;
/** OpenSSH's own texts for a host that cannot be reached at all (no credential involved). */
const SSH_UNREACHABLE_DETAIL =
  /ssh: connect to host \S+ port \d+: (?:Connection refused|Connection timed out|Operation timed out|No route to host|Network is unreachable|Host is down)|ssh: Could not resolve hostname|Connection timed out during banner exchange/i;
const MAX_CAUSE_DEPTH = 8;

export function buildSshPasswordRequiredMessage(): string {
  return `${SSH_PASSWORD_REQUIRED_PREFIX}${SSH_HOST_PHRASE}${SSH_PASSWORD_REQUIRED_SUFFIX}`;
}

export function buildSshKeyPassphraseRequiredMessage(): string {
  return SSH_KEY_PASSPHRASE_REQUIRED_MESSAGE;
}

export function buildSshHostTrustRequiredMessage(): string {
  return SSH_HOST_TRUST_REQUIRED_MESSAGE;
}

/**
 * The target needs a credential or a host-identity decision from the user before it can be used.
 * `message` is value-free; `details` (target, key path, challenge) goes only to the client.
 */
export class SshTargetAuthRequiredError extends Error {
  readonly _tag = "SshTargetAuthRequiredError";

  constructor(
    readonly executionTargetId: string,
    readonly authMode: TurnStartRemoteTargetAuthMode,
    message: string,
    readonly details?: SshErrorDetails,
  ) {
    super(message);
    this.name = "SshTargetAuthRequiredError";
  }
}

const authModeFromText = (text: string): TurnStartRemoteTargetAuthMode | undefined => {
  if (
    (text.includes(SSH_PASSWORD_REQUIRED_PREFIX) && text.includes(SSH_PASSWORD_REQUIRED_SUFFIX)) ||
    text.includes(SSH_PASSWORD_AUTH_REQUIRED_MESSAGE)
  ) {
    return "password";
  }
  if (
    (text.includes(SSH_KEY_PASSPHRASE_PREFIX) && text.includes(SSH_KEY_PASSPHRASE_MARKER)) ||
    text.includes(SSH_KEY_PASSPHRASE_REQUIRED_MESSAGE)
  ) {
    return "ssh-key-passphrase";
  }
  if (
    text.includes(SSH_HOST_TRUST_REQUIRED_PREFIX) ||
    text.includes(SSH_HOST_TRUST_REQUIRED_MESSAGE)
  ) {
    return "host-trust";
  }
  return undefined;
};

const fromText = (text: string): TurnStartRemoteTargetFailure | undefined => {
  const authMode = authModeFromText(text);
  if (authMode !== undefined) return { reason: "auth-required", authMode };
  if (text.includes(REMOTE_TARGET_DISCONNECTED_MESSAGE)) return { reason: "disconnected" };
  if (SSH_UNREACHABLE_DETAIL.test(text)) return { reason: "unreachable" };
  return undefined;
};

const readField = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

const stringField = (value: unknown, key: string): string | undefined => {
  const field = readField(value, key);
  return typeof field === "string" ? field : undefined;
};

/** SSH owner errors by name, including the legacy owner-error name, across module instances. */
const SSH_OWNER_ERROR_NAMES = new Set([
  "SshOwnerClientOwnerError",
  "PickerProofOwnerError",
  "SshOwnerOperationError",
]);
/** Owner codes that mean the target itself cannot be reached right now. */
const SSH_OWNER_UNREACHABLE_CODES = new Set([
  "transportLost",
  "targetHostUnresolved",
  "targetUnreachableTimedOut",
  "targetUnreachableRefused",
  "targetUnreachableNoRoute",
  "jumpHostUnreachable",
  "sessionQuota",
  // The connection did not become ready in time, or dropped mid-request (not resent).
  "connectionTimedOut",
  "connectionLostNotRetried",
]);

const sshOwnerCode = (value: unknown): string | undefined => {
  const name = stringField(value, "name");
  return name !== undefined && SSH_OWNER_ERROR_NAMES.has(name)
    ? stringField(value, "code")
    : undefined;
};

function sshOwnerFailureReason(value: unknown): TurnStartRemoteTargetFailure["reason"] | undefined {
  const code = sshOwnerCode(value);
  if (code === "targetDisconnected") return "disconnected";
  return code !== undefined && SSH_OWNER_UNREACHABLE_CODES.has(code) ? "unreachable" : undefined;
}

/**
 * Whether any error on the `.cause` chain is an SSH owner failure. The SSH connection, not the
 * provider session, failed: turn-start classification never treats it as a dead session.
 */
export function hasSshOwnerFailure(error: unknown): boolean {
  return sshOwnerFailureCode(error) !== undefined;
}

/** The owner code of the first SSH owner failure on the `.cause` chain, if any. */
export function sshOwnerFailureCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current != null; depth++) {
    const code = sshOwnerCode(current);
    if (code !== undefined) return code;
    const next = readField(current, "cause");
    if (next === current) break;
    current = next;
  }
  return undefined;
}

/** Typed match by `_tag`/`code`, so errors from another module instance still match. */
const fromTyped = (value: unknown): TurnStartRemoteTargetFailure | undefined => {
  const tag = readField(value, "_tag");
  const executionTargetId = stringField(value, "executionTargetId");
  if (tag === "SshTargetAuthRequiredError") {
    const authMode = readField(value, "authMode") as TurnStartRemoteTargetAuthMode | undefined;
    return {
      reason: "auth-required",
      ...(executionTargetId !== undefined ? { executionTargetId } : {}),
      ...(authMode !== undefined ? { authMode } : {}),
    };
  }
  const ownerReason = sshOwnerFailureReason(value);
  if (ownerReason !== undefined) {
    return {
      reason: ownerReason,
      ...(executionTargetId !== undefined ? { executionTargetId } : {}),
    };
  }
  if (
    tag === "RemoteTargetDisconnectedError" ||
    readField(value, "code") === REMOTE_TARGET_DISCONNECTED_CODE
  ) {
    return {
      reason: "disconnected",
      ...(executionTargetId !== undefined ? { executionTargetId } : {}),
    };
  }
  return undefined;
};

const textsOf = (value: unknown): ReadonlyArray<string> => {
  if (typeof value === "string") return [value];
  return ["detail", "issue", "message"]
    .map((key) => stringField(value, key))
    .filter((text): text is string => text !== undefined);
};

/**
 * Describes why a turn start could not use its SSH target, or `undefined` when the failure is
 * not a remote-target failure. Walks the `.cause` chain (adapters keep the original error as
 * `cause`); typed errors win over the message fallback at every depth.
 */
export function describeRemoteTargetUnavailable(
  error: unknown,
): TurnStartRemoteTargetFailure | undefined {
  let textMatch: TurnStartRemoteTargetFailure | undefined;
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current != null; depth++) {
    const typed = fromTyped(current);
    if (typed !== undefined) return typed;
    if (textMatch === undefined) {
      for (const text of textsOf(current)) {
        textMatch = fromText(text);
        if (textMatch !== undefined) break;
      }
    }
    const next = readField(current, "cause");
    if (next === current) break;
    current = next;
  }
  return textMatch;
}

export function isRemoteTargetUnavailable(error: unknown): boolean {
  return describeRemoteTargetUnavailable(error) !== undefined;
}

import type { SshOwnerClientOperation } from "./sshOwnerClient.codec.ts";
import type { Outcome } from "./sshOwnerClient.codec.outcome.ts";
import type {
  CredentialKind,
  CredentialState,
  CredentialUnlockLease,
} from "./sshOwnerClient.codec.credential.ts";
import type { KeyboardInteractivePrompt } from "./sshOwnerClient.codec.keyboardInteractive.ts";
import {
  invalid,
  SshOwnerClientOwnerError,
  PROOF_TOKEN_BYTES,
} from "./sshOwnerClient.codec.wire.ts";

/**
 * In-app password and key-passphrase verbs on one bound target (v1.credential.proto). No
 * secret is an operand: the caller writes it to the socket `openCredentialUnlock` returns,
 * then commits. Every verb queues behind an in-flight exchange.
 */
export interface SshOwnerClientProductionCredentialClient {
  inspectCredential(): Promise<CredentialState>;
  openCredentialUnlock(
    lease: Uint8Array,
    credential: Exclude<CredentialKind, "none">,
  ): Promise<CredentialUnlockLease>;
  commitCredentialUnlock(lease: Uint8Array): Promise<CredentialState>;
  lockCredential(): Promise<CredentialState>;
  /** U26: start a keyboard-interactive login; the first prompt, or the unlocked state. */
  beginKeyboardInteractive(lease: Uint8Array): Promise<KeyboardInteractiveStep>;
  /** U26: the answer for `round` is already written to that prompt's socket. */
  answerKeyboardInteractive(lease: Uint8Array, round: number): Promise<KeyboardInteractiveStep>;
  cancelKeyboardInteractive(lease: Uint8Array): Promise<CredentialState>;
}

export type KeyboardInteractiveStep =
  | { readonly kind: "prompt"; readonly value: KeyboardInteractivePrompt }
  | { readonly kind: "unlocked"; readonly value: CredentialState };

type Execute = (operation: SshOwnerClientOperation) => Promise<Outcome>;

const copyLease = (lease: Uint8Array) => {
  if (lease.length !== PROOF_TOKEN_BYTES) throw new SshOwnerClientOwnerError("invalidOperands");
  return Uint8Array.from(lease);
};

export function makeSshOwnerClientProductionCredentialClient(
  queued: Execute,
): SshOwnerClientProductionCredentialClient {
  const state = async (operation: SshOwnerClientOperation) => {
    const outcome = await queued(operation);
    return outcome.kind === "credentialState" ? outcome.value : invalid();
  };
  const step = async (operation: SshOwnerClientOperation): Promise<KeyboardInteractiveStep> => {
    const outcome = await queued(operation);
    if (outcome.kind === "keyboardInteractivePrompt")
      return { kind: "prompt", value: outcome.value };
    if (outcome.kind === "credentialState" && outcome.value.unlocked)
      return { kind: "unlocked", value: outcome.value };
    return invalid();
  };
  return {
    inspectCredential: () => state({ kind: "inspectCredential" }),
    async openCredentialUnlock(lease, credential) {
      const outcome = await queued({
        kind: "credentialUnlockOpen",
        lease: copyLease(lease),
        credential,
      });
      return outcome.kind === "credentialUnlockLease" ? outcome.value : invalid();
    },
    commitCredentialUnlock: (lease) =>
      state({ kind: "credentialUnlockCommit", lease: copyLease(lease) }),
    lockCredential: () => state({ kind: "credentialLock" }),
    beginKeyboardInteractive: (lease) =>
      step({ kind: "keyboardInteractiveBegin", lease: copyLease(lease) }),
    answerKeyboardInteractive: (lease, round) =>
      step({ kind: "keyboardInteractiveAnswer", lease: copyLease(lease), round }),
    cancelKeyboardInteractive: (lease) =>
      state({ kind: "keyboardInteractiveCancel", lease: copyLease(lease) }),
  };
}

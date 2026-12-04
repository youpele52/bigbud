import type { SshOwnerClientOperation } from "./sshOwnerClient.codec.ts";
import type { Outcome } from "./sshOwnerClient.codec.outcome.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import {
  buildSshKeyPassphraseRequiredMessage,
  buildSshPasswordRequiredMessage,
  SshTargetAuthRequiredError,
} from "./sshTargetUnavailable.ts";

/**
 * Turns an owner `credentialRequired` refusal on any bound-target verb (picker, provider,
 * terminal, Git, workspace, shell) into the typed prompt error (value-free message, structured
 * details) the web client reads, so every path opens the same in-app password or passphrase
 * dialog and retries its action.
 * The credential kind comes from one `inspectCredential` on the same target; any other error
 * passes through unchanged.
 *
 * @module sshOwnerClient.client.credentialPrompt
 */
export async function credentialPromptFor(
  error: unknown,
  operation: SshOwnerClientOperation,
  targetId: string,
  inspect: (operation: SshOwnerClientOperation) => Promise<Outcome>,
): Promise<unknown> {
  if (
    !(error instanceof SshOwnerClientOwnerError) ||
    error.code !== "credentialRequired" ||
    operation.kind === "inspectCredential"
  )
    return error;
  const outcome = await inspect({ kind: "inspectCredential" }).catch(() => undefined);
  const state = outcome?.kind === "credentialState" ? outcome.value : undefined;
  const runtimeId = targetId.startsWith("ssh:") ? targetId : `ssh:${targetId}`;
  if (state?.credential === "password")
    return new SshTargetAuthRequiredError(
      runtimeId,
      "password",
      buildSshPasswordRequiredMessage(),
      { target: runtimeId },
    );
  if (state?.credential === "keyPassphrase" && state.identity)
    return new SshTargetAuthRequiredError(
      runtimeId,
      "ssh-key-passphrase",
      buildSshKeyPassphraseRequiredMessage(),
      { target: runtimeId, keyPath: state.identity },
    );
  return error;
}

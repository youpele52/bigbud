import type { SshOwnerClientOperation } from "./sshOwnerClient.codec.ts";
import type { CredentialState } from "./sshOwnerClient.codec.credential.ts";
import type { Outcome } from "./sshOwnerClient.codec.outcome.ts";
import type { SshOwnerClientTrust } from "./sshOwnerClient.codec.trust.ts";
import { invalid, SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import { hostTrustPromptFor } from "./sshOwnerHostTrustChallenge.ts";
import { credentialRequiredError } from "./sshOwnerProductionCredential.ts";
import type { SshTargetAuthRequiredError } from "./sshTargetUnavailable.ts";

/**
 * Turns an owner `trustRequired` or `credentialRequired` refusal on any bound-target verb
 * (picker, provider, terminal, Git, workspace, shell, sign-in) into the typed prompt error
 * (value-free message, structured details) the web client reads, so every path opens the same
 * in-app dialog and retries its action.
 *
 * Trust comes before the password, and the owner enforces that order: a password or passphrase
 * target without its unlocked master answers `trustRequired` while a leg of its route has no pin
 * (read locally, no key scan), and `credentialRequired` only once it has one. So
 * `trustRequired` gets the `host-trust` prompt with its challenge (one `inspectTrust`, the only
 * key scan), and `credentialRequired` goes straight to the password or passphrase prompt (kind
 * from one `inspectCredential`). Any other error passes through unchanged.
 *
 * @module sshOwnerClient.client.credentialPrompt
 */

/** The owner reads behind a sign-in prompt, for one target. */
export interface SignInInspectors {
  /** `undefined`: no trust step (the refused verb is itself a trust verb). */
  readonly inspectTrust?: () => Promise<SshOwnerClientTrust>;
  readonly inspectCredential?: () => Promise<CredentialState>;
}

/** The typed prompt for a `trustRequired` or `credentialRequired` code, if one applies. */
export async function signInPromptFor(
  code: string,
  targetId: string,
  { inspectTrust, inspectCredential }: SignInInspectors,
): Promise<SshTargetAuthRequiredError | undefined> {
  // An inspection that fails leaves the caller's own error (no prompt from a guess).
  if (code === "trustRequired")
    return inspectTrust
      ? hostTrustPromptFor(targetId, inspectTrust).catch(() => undefined)
      : undefined;
  if (code === "credentialRequired" && inspectCredential)
    return credentialRequiredError({ inspectCredential }, targetId);
  return undefined;
}

/** Inspection verbs never inspect again (no recursion); a trust verb gets no trust step. */
const TRUST_KINDS: ReadonlySet<string> = new Set(["inspectTrust", "approveTrust"]);

export async function credentialPromptFor(
  error: unknown,
  operation: SshOwnerClientOperation,
  targetId: string,
  inspect: (operation: SshOwnerClientOperation) => Promise<Outcome>,
): Promise<unknown> {
  if (!(error instanceof SshOwnerClientOwnerError) || operation.kind === "inspectCredential")
    return error;
  const runtimeId = targetId.startsWith("ssh:") ? targetId : `ssh:${targetId}`;
  const prompt = await signInPromptFor(error.code, runtimeId, {
    ...(TRUST_KINDS.has(operation.kind)
      ? {}
      : {
          inspectTrust: async () => {
            const outcome = await inspect({ kind: "inspectTrust" });
            return outcome.kind === "trust" ? outcome.value : invalid();
          },
        }),
    inspectCredential: async () => {
      const outcome = await inspect({ kind: "inspectCredential" });
      return outcome.kind === "credentialState" ? outcome.value : invalid();
    },
  });
  return prompt ?? error;
}

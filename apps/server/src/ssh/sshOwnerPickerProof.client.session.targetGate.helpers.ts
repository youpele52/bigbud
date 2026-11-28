/**
 * Small pure helpers of the per-target connection gate.
 *
 * @module sshOwnerPickerProof.client.session.targetGate.helpers
 */
import { SSH_HOST_PHRASE } from "@bigbud/contracts/constants/sshHost.constant.ts";
import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails.ts";
import {
  gateCodeOf,
  RESOLVING_KINDS,
} from "./sshOwnerPickerProof.client.session.targetGate.codes.ts";
import { PickerProofOwnerError } from "./sshOwnerPickerProof.codec.wire.ts";

/** The plain, value-free answer of a target the owner fenced (typed `outcomeUnknown`). */
export function hostFenceError(): PickerProofOwnerError {
  const host = SSH_HOST_PHRASE;
  const error = new PickerProofOwnerError("outcomeUnknown");
  error.message = `A terminal on ${host} did not start cleanly and may still be running. Reconnect ${host} to continue.`;
  return error;
}

/** Whether a repair verb's result makes the target usable (a final sign-in, not a round). */
export function resolvesConnection(kind: string, result: unknown): boolean {
  if (!RESOLVING_KINDS.has(kind)) return false;
  const outcome = result as { kind?: unknown; value?: { unlocked?: unknown } } | undefined;
  if (outcome?.kind === "keyboardInteractivePrompt") return false;
  return !(outcome?.kind === "credentialState" && outcome.value?.unlocked === false);
}

/** The sign-in prompt's value-free message (`SshTargetAuthRequiredError`), as the web shows it. */
export function promptOf(error: unknown): string | undefined {
  const value = error as { name?: unknown; message?: unknown } | null;
  return value?.name === "SshTargetAuthRequiredError" && typeof value.message === "string"
    ? value.message.slice(0, 2048)
    : undefined;
}

/** The sign-in prompt's structured details (key path, challenge), which only the web receives. */
export function promptDetailsOf(error: unknown): SshErrorDetails | undefined {
  const value = error as { name?: unknown; details?: unknown } | null;
  return value?.name === "SshTargetAuthRequiredError" &&
    typeof value.details === "object" &&
    value.details !== null
    ? (value.details as SshErrorDetails)
    : undefined;
}

/** Why an attempt never reached the owner: its own code, else a busy owner pipe. */
export const unsentReason = (error: unknown) => gateCodeOf(error) ?? "ownerBusy";

/** A pause that ends early, with the caller's abort reason, when the caller gives up. */
export function pauseFor(sleep: (ms: number) => Promise<void>, ms: number, signal?: AbortSignal) {
  if (!signal) return sleep(ms);
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    void sleep(ms).then(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    });
  });
}

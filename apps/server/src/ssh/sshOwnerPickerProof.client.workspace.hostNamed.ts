import { SSH_HOST_PHRASE } from "@bigbud/contracts/constants/sshHost.constant.ts";
import { sshOwnerHostErrorMessage } from "./sshOwnerErrorMessages.ts";
import { PickerProofOwnerError } from "./sshOwnerPickerProof.codec.wire.ts";

/**
 * Words a host-side folder refusal from a workspace verb as the host's own answer, with the
 * neutral `SSH_HOST_PHRASE` (the web replaces it with the host's name; server text and traces
 * carry no host). Every verb's first operand carries the `executionTargetId` it ran on. Other
 * errors, and refusals without a target, keep their text.
 *
 * @module sshOwnerPickerProof.client.workspace.hostNamed
 */
export function withHostNamedFolderRefusals<T extends object>(client: T): T {
  const named: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(client)) {
    named[key] =
      typeof value === "function"
        ? async (input: unknown, ...rest: unknown[]) => {
            try {
              return await value(input, ...rest);
            } catch (error) {
              throw nameFolderRefusalHost(error, input);
            }
          }
        : value;
  }
  return named as T;
}

/** `error` with its host named when it is a host-side folder refusal for `input`'s target. */
export function nameFolderRefusalHost(error: unknown, input: unknown): unknown {
  const targetId = (input as { readonly executionTargetId?: unknown } | null)?.executionTargetId;
  if (!(error instanceof PickerProofOwnerError) || typeof targetId !== "string") return error;
  const message = sshOwnerHostErrorMessage(error.code, SSH_HOST_PHRASE);
  if (message) error.message = message;
  return error;
}

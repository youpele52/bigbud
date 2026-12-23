import type { RemoteAgentPtyProcess } from "./remoteAgentPtyClient.ts";
import type { RemoteAgentConnection } from "./remoteAgentConnection.ts";
import type { RemoteAgentOwner } from "./remoteAgentOwners.ts";
import type { RemoteAgentOwnedInput } from "./remoteAgentOwnedPty.input.ts";

/** Both helper and full-agent PTYs persist only sequence and reconciliation evidence. */
export function bindPtyDurability(
  process: RemoteAgentPtyProcess,
  ownedInput: RemoteAgentOwnedInput | undefined,
  update: (
    transition: (current: RemoteAgentOwner) => RemoteAgentOwner,
  ) => Promise<RemoteAgentOwner>,
) {
  process.setDurability({
    allocated: (sequence, bytes) =>
      ownedInput
        ? ownedInput.allocated(sequence, bytes)
        : update((current) => ({ ...current, nextInputSequence: sequence + 1 })).then(
            () => undefined,
          ),
    acknowledged: (sequence) =>
      ownedInput
        ? ownedInput.acknowledged(sequence)
        : update((current) => ({
            ...current,
            inputAcknowledged: Math.max(current.inputAcknowledged, sequence),
          })).then(() => undefined),
    output: (sequence) =>
      update((current) => ({
        ...current,
        outputSequence: Math.max(sequence, current.outputSequence),
      })).then(() => undefined),
    ...(ownedInput
      ? {
          reconcile: (connection: RemoteAgentConnection, signal: AbortSignal) =>
            ownedInput.reconcile(connection, signal),
        }
      : {}),
  });
}

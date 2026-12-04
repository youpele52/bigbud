import { withPickerReadCancellation, type SendPickerCancel } from "./sshOwnerClient.client.list.ts";
import type { Outcome } from "./sshOwnerClient.codec.outcome.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";

export interface SshOwnerClientHealthClient {
  sampleSshOwnerHealth(executionTargetId: string): Promise<boolean>;
  sampleCancellableSshOwnerHealth(executionTargetId: string, signal: AbortSignal): Promise<boolean>;
}

export function makeSshOwnerClientHealthClient(
  targetId: string,
  submit: (
    beforeDispatch?: (id: Uint8Array) => void,
  ) => Promise<Exclude<Outcome, { kind: "error" }>>,
  sendCancel?: SendPickerCancel,
): SshOwnerClientHealthClient {
  const sample = async (executionTargetId: string, beforeDispatch?: (id: Uint8Array) => void) => {
    if (executionTargetId !== targetId) throw new SshOwnerClientOwnerError("invalidOperands");
    const outcome = await submit(beforeDispatch);
    if (outcome.kind !== "proofHealth") throw new SshOwnerClientOwnerError("protocolError");
    return outcome.value;
  };
  return {
    sampleSshOwnerHealth: (id) => sample(id),
    sampleCancellableSshOwnerHealth: (id, signal) =>
      withPickerReadCancellation(signal, sendCancel, "healthCancelled", (beforeDispatch) =>
        sample(id, beforeDispatch),
      ),
  };
}

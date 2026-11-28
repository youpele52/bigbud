import { SSH_HOST_PHRASE } from "@bigbud/contracts/constants/sshHost.constant.ts";
import type { NativeDirectSshTerminalBinding } from "../terminal-host/localTerminalHost.directSsh.owner.port.ts";
import type { PickerProofTerminal } from "./sshOwnerPickerProof.codec.terminal.ts";
import type { PickerProofTerminalAdapterClient } from "./sshOwnerPickerProof.terminalAdapter.ts";

export const hexProofToken = (value: Uint8Array) => Buffer.from(value).toString("hex");

export function makeProofTerminalBinding(
  targetId: string,
  recoverRetained: boolean,
  useOwner: <A>(
    use: (owner: PickerProofTerminalAdapterClient) => Promise<A>,
    background?: boolean,
  ) => Promise<A>,
) {
  // The terminal belongs to an earlier SSH connection (or another host).
  const outside = () =>
    new Error(
      `This terminal on ${SSH_HOST_PHRASE} belongs to an earlier SSH connection. Open it again.`,
    );
  let lastPid: number | undefined;
  let verifiedOwnerEpoch: string | undefined;
  const signalCheck = (binding: NativeDirectSshTerminalBinding, signal: AbortSignal) => {
    signal.throwIfAborted();
    if (
      binding.targetId !== targetId ||
      (recoverRetained &&
        verifiedOwnerEpoch !== undefined &&
        verifiedOwnerEpoch !== binding.ownerEpoch)
    )
      throw outside();
  };
  return {
    signalCheck,
    useBinding: <A>(
      binding: NativeDirectSshTerminalBinding,
      signal: AbortSignal,
      use: (owner: PickerProofTerminalAdapterClient) => Promise<A>,
      /** Output polls: never take the host's sign-in prompt. */
      background = false,
    ) =>
      useOwner((owner) => {
        signalCheck(binding, signal);
        if (binding.ownerEpoch !== hexProofToken(owner.ownerEpoch)) throw outside();
        return use(owner);
      }, background),
    verify(
      binding: NativeDirectSshTerminalBinding,
      lease: Uint8Array,
      receipt: PickerProofTerminal,
    ) {
      if (
        !Buffer.from(receipt.lease).equals(lease) ||
        (recoverRetained &&
          (!receipt.birthGeneration ||
            hexProofToken(receipt.birthGeneration) !== binding.targetGeneration)) ||
        (lastPid !== undefined && lastPid !== receipt.pid)
      )
        throw new Error(
          `The terminal on ${SSH_HOST_PHRASE} answered for another session. Open it again.`,
        );
      lastPid = receipt.pid;
      verifiedOwnerEpoch = binding.ownerEpoch;
      return receipt;
    },
    hasReceipt: () => lastPid !== undefined,
    resetReceipt: () => {
      lastPid = undefined;
    },
  };
}

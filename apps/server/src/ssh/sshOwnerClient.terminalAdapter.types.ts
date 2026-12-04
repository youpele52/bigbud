import { SSH_HOST_PHRASE } from "@bigbud/contracts/constants/sshHost.constant.ts";
import type { PtyProcess } from "../terminal/Services/PTY.ts";
import type { SshOwnerClientOwner } from "./sshOwnerClient.client.ts";
import type { verifySshOwnerTerminalReplay } from "./sshOwnerClient.terminalAdapter.replay.ts";

/**
 * Types, limits and the plain user messages of the owner terminal adapter
 * (`sshOwnerClient.terminalAdapter`).
 *
 * @module sshOwnerClient.terminalAdapter.types
 */
export type SshOwnerClientTerminalAdapterClient = Pick<
  SshOwnerClientOwner,
  | "ownerEpoch"
  | "prepareSshOwnerTerminal"
  | "cancelSshOwnerTerminalReservation"
  | "openReservedSshOwnerTerminal"
  | "proofTerminalStatus"
  | "closeSshOwnerTerminal"
  | "writeSshOwnerTerminalInput"
  | "resizeSshOwnerTerminal"
  | "replaySshOwnerTerminal"
>;

export type ReplayCut = ReturnType<typeof verifySshOwnerTerminalReplay> & {
  readonly final?: boolean;
};
export type InteractiveClient = {
  readonly withOwner: <A>(
    use: (owner: SshOwnerClientTerminalAdapterClient) => Promise<A>,
    options?: { readonly background?: boolean },
  ) => Promise<A>;
};
export type Observer = PtyProcess & { detach(): void; finish(): void };

export const INPUT_CHUNK_BYTES = 4096;
export const MAX_INPUT_BYTES = 256 * 1024;
export const STATUS_INTERVAL_MS = 250;

/** Plain, value-free messages (`SSH_HOST_PHRASE`; the web names the host), never a component. */
export function terminalAdapterMessages() {
  const host = SSH_HOST_PHRASE;
  return {
    closeUnconfirmed: `bigbud could not confirm the terminal on ${host} closed. Try closing it again.`,
    ended: `The terminal on ${host} has ended.`,
    notReattachable: `The terminal on ${host} cannot be reattached. Open a new terminal.`,
    stopped: `The terminal on ${host} stopped responding.`,
    inputUnconfirmed: `Typing in the terminal on ${host} could not be confirmed. It was not sent again.`,
    closeOnly: `The terminal on ${host} can only be closed, not signalled.`,
  };
}

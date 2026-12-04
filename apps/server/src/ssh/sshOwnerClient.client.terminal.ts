import type { Outcome } from "./sshOwnerClient.codec.outcome.ts";
import type {
  SshOwnerClientPrepareTerminalInput,
  SshOwnerClientTerminal,
  SshOwnerClientTerminalReplay,
  SshOwnerTerminalOperation,
} from "./sshOwnerClient.codec.terminal.ts";
import type {
  SshSystemStatusSample,
  SystemStatusOperation,
} from "./sshOwnerClient.codec.systemStatus.ts";
import type { TerminalProcessSnapshot } from "./sshOwnerClient.codec.terminalOutcome.ts";
import {
  invalid,
  SshOwnerClientOwnerError,
  PROOF_TOKEN_BYTES,
} from "./sshOwnerClient.codec.wire.ts";

export interface SshOwnerClientTerminalReservation {
  readonly lease: Uint8Array;
  readonly ownerEpoch: Uint8Array;
  readonly targetGeneration: Uint8Array;
}

export interface SshOwnerClientTerminalClient {
  probeSshOwnerTerminalCwd(cwd: string): Promise<string>;
  openSshOwnerTerminal(): Promise<SshOwnerClientTerminal>;
  prepareSshOwnerTerminal(
    input: SshOwnerClientPrepareTerminalInput,
  ): Promise<SshOwnerClientTerminalReservation>;
  openReservedSshOwnerTerminal(lease: Uint8Array): Promise<SshOwnerClientTerminal>;
  cancelSshOwnerTerminalReservation(lease: Uint8Array): Promise<void>;
  proofTerminalStatus(lease: Uint8Array): Promise<SshOwnerClientTerminal>;
  replaySshOwnerTerminal(
    lease: Uint8Array,
    afterSequence: number,
  ): Promise<SshOwnerClientTerminalReplay>;
  closeSshOwnerTerminal(lease: Uint8Array): Promise<SshOwnerClientTerminal>;
  writeSshOwnerTerminalInput(
    lease: Uint8Array,
    sequence: number,
    data: Uint8Array,
  ): Promise<SshOwnerClientTerminal>;
  resizeSshOwnerTerminal(
    lease: Uint8Array,
    cols: number,
    rows: number,
  ): Promise<SshOwnerClientTerminal>;
  /** W2 T-term (production): this lease's remote shell and its descendants. */
  inspectTerminal(lease: Uint8Array): Promise<TerminalProcessSnapshot>;
  /** U16 (production): absolute shells from the target's `/etc/shells`. */
  listTerminalShells(): Promise<ReadonlyArray<string>>;
  /** W7 (production): one fixed read-only stats sample over the target's master, owner-parsed. */
  sampleSystemStatus(): Promise<SshSystemStatusSample>;
}

function copyLease(lease: Uint8Array) {
  if (lease.length !== PROOF_TOKEN_BYTES) throw new SshOwnerClientOwnerError("invalidOperands");
  return Uint8Array.from(lease);
}

export function makeSshOwnerClientTerminalClient(
  execute: (operation: SshOwnerTerminalOperation | SystemStatusOperation) => Promise<Outcome>,
  copyEpochAndGeneration: () => Omit<SshOwnerClientTerminalReservation, "lease">,
): SshOwnerClientTerminalClient {
  const terminal = async (operation: SshOwnerTerminalOperation) => {
    const outcome = await execute(operation);
    return outcome.kind === "proofTerminal" ? outcome.value : invalid();
  };
  return {
    async probeSshOwnerTerminalCwd(cwd) {
      const outcome = await execute({ kind: "proofTerminalCwd", cwd });
      return outcome.kind === "proofTerminalCwd" ? outcome.value : invalid();
    },
    openSshOwnerTerminal: () => terminal({ kind: "openSshOwnerTerminal" }),
    async prepareSshOwnerTerminal(input) {
      // Admission and request capture happen synchronously when execute starts.
      const binding = copyEpochAndGeneration();
      const outcome = await execute({ ...input, kind: "prepareSshOwnerTerminal" });
      if (outcome.kind !== "proofTerminalReservation") return invalid();
      return { ...binding, lease: outcome.value.lease };
    },
    async openReservedSshOwnerTerminal(lease) {
      return terminal({ kind: "openSshOwnerTerminal", lease: copyLease(lease) });
    },
    async cancelSshOwnerTerminalReservation(lease) {
      const outcome = await execute({
        kind: "cancelSshOwnerTerminalReservation",
        lease: copyLease(lease),
      });
      if (outcome.kind !== "proofTerminalReservation") return invalid();
    },
    async proofTerminalStatus(lease) {
      return terminal({ kind: "proofTerminalStatus", lease: copyLease(lease) });
    },
    async replaySshOwnerTerminal(lease, afterSequence) {
      const outcome = await execute({
        kind: "proofTerminalReplay",
        lease: copyLease(lease),
        afterSequence,
      });
      return outcome.kind === "proofTerminalReplay" ? outcome.value : invalid();
    },
    async closeSshOwnerTerminal(lease) {
      return terminal({ kind: "closeSshOwnerTerminal", lease: copyLease(lease) });
    },
    async writeSshOwnerTerminalInput(lease, sequence, data) {
      if (data.length < 1 || data.length > 4096)
        throw new SshOwnerClientOwnerError("invalidOperands");
      return terminal({
        kind: "proofTerminalInput",
        lease: copyLease(lease),
        sequence,
        data: Uint8Array.from(data),
      });
    },
    async resizeSshOwnerTerminal(lease, cols, rows) {
      return terminal({ kind: "proofTerminalResize", lease: copyLease(lease), cols, rows });
    },
    async inspectTerminal(lease) {
      const requested = copyLease(lease);
      const outcome = await execute({ kind: "terminalInspect", lease: requested });
      if (outcome.kind !== "terminalProcesses") return invalid();
      // The snapshot must answer for this exact lease.
      return Buffer.from(outcome.value.lease).equals(requested) ? outcome.value : invalid();
    },
    async listTerminalShells() {
      const outcome = await execute({ kind: "listTerminalShells" });
      return outcome.kind === "terminalShells" ? outcome.value : invalid();
    },
    async sampleSystemStatus() {
      const outcome = await execute({ kind: "sampleSystemStatus" });
      return outcome.kind === "systemStatusSample" ? outcome.value : invalid();
    },
  };
}

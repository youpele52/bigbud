import { decodeMessage, WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { isExactRemotePath } from "./sshOwnerClient.codec.gitUpload.ts";
import {
  bytesValue,
  invalid,
  SshOwnerClientOwnerError,
  PROOF_TOKEN_BYTES,
  stringValue,
  uintValue,
} from "./sshOwnerClient.codec.wire.ts";

/**
 * Direct SSH terminal hook relay lease (Request 230–232, Reply 121). The owner runs the
 * managed agent's fixed `--terminal-hook-relay` command and proxies its stdio through a
 * private socket, exactly like the Git upload lease; no operand names a command or path.
 */
export type TerminalHookRelayOperation = {
  readonly kind: "terminalHookRelayOpen" | "terminalHookRelayStatus" | "terminalHookRelayClose";
  readonly lease: Uint8Array;
};

export type TerminalHookRelayState = { readonly lease: Uint8Array } & (
  | { readonly phase: "listening"; readonly socketPath: string }
  | { readonly phase: "exited"; readonly exitCode: number }
  | { readonly phase: "streaming" | "closed" | "lost" | "rejected" | "unconfirmed" }
);

const FIELDS = {
  terminalHookRelayOpen: 230,
  terminalHookRelayStatus: 231,
  terminalHookRelayClose: 232,
} as const;

export function isTerminalHookRelayOperation(operation: {
  readonly kind: string;
}): operation is TerminalHookRelayOperation {
  return operation.kind in FIELDS;
}

export function writeTerminalHookRelay(writer: WireWriter, operation: TerminalHookRelayOperation) {
  if (operation.lease.length !== PROOF_TOKEN_BYTES)
    throw new SshOwnerClientOwnerError("invalidOperands");
  const operands = new WireWriter();
  operands.fieldBytes(1, operation.lease);
  writer.fieldRepeatedMessage(FIELDS[operation.kind], operands.finish());
}

const PHASES = {
  2: "streaming",
  4: "closed",
  5: "lost",
  6: "rejected",
  7: "unconfirmed",
} as const;

export function readTerminalHookRelay(bytes: Uint8Array): TerminalHookRelayState {
  let lease: Uint8Array | undefined;
  let phase: number | undefined;
  let socketPath: string | undefined;
  let exitCode: number | undefined;
  decodeMessage(bytes, (field, wire, reader) => {
    if (field === 1 && lease === undefined) lease = bytesValue(wire, reader);
    else if (field === 2 && phase === undefined) phase = uintValue(wire, reader);
    else if (field === 3 && socketPath === undefined) socketPath = stringValue(wire, reader);
    else if (field === 4 && exitCode === undefined) exitCode = uintValue(wire, reader);
    else return invalid();
  });
  if (lease?.length !== PROOF_TOKEN_BYTES) return invalid();
  if (phase === 1 && socketPath !== undefined && exitCode === undefined)
    return isExactRemotePath(socketPath) ? { lease, phase: "listening", socketPath } : invalid();
  if (phase === 3 && exitCode !== undefined && exitCode <= 254 && socketPath === undefined)
    return { lease, phase: "exited", exitCode };
  if (socketPath !== undefined || exitCode !== undefined) return invalid();
  const named = phase === undefined ? undefined : PHASES[phase as keyof typeof PHASES];
  return named ? { lease, phase: named } : invalid();
}

/** Mirrors the owner: one absolute, normalized path of plain characters, at most 1 KiB. */
export function isTerminalHookEnvFile(path: string): boolean {
  return (
    path.startsWith("/") &&
    path.length <= 1024 &&
    /^[A-Za-z0-9/._-]+$/.test(path) &&
    !path.split("/").some((part) => part === "." || part === "..")
  );
}

import type { WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import {
  readGitReceive,
  writeGitReceive,
  type GitReceiveOperation,
  type GitReceiveState,
} from "./sshOwnerClient.codec.gitReceive.ts";
import {
  readGitUpload,
  writeGitUpload,
  type GitUploadOperation,
  type GitUploadState,
} from "./sshOwnerClient.codec.gitUpload.ts";
import {
  isTerminalHookRelayOperation,
  readTerminalHookRelay,
  writeTerminalHookRelay,
  type TerminalHookRelayOperation,
  type TerminalHookRelayState,
} from "./sshOwnerClient.codec.terminalHookRelay.ts";

/**
 * Owner stream leases: U15 Git upload (Request 77–79, Reply 50) and receive (110–112, 66),
 * and the Direct SSH terminal hook relay (230–232, 121), which shares the upload worker.
 */
export type GitLeaseOperation =
  | GitUploadOperation
  | GitReceiveOperation
  | TerminalHookRelayOperation;

export type GitLeaseOutcome =
  | { readonly kind: "gitUpload"; readonly value: GitUploadState }
  | { readonly kind: "gitReceive"; readonly value: GitReceiveState }
  | { readonly kind: "terminalHookRelay"; readonly value: TerminalHookRelayState };

function isReceive(operation: GitLeaseOperation): operation is GitReceiveOperation {
  return (
    operation.kind === "gitReceiveOpen" ||
    operation.kind === "gitReceiveStatus" ||
    operation.kind === "gitReceiveClose"
  );
}

export function writeGitLease(writer: WireWriter, operation: GitLeaseOperation) {
  if (isTerminalHookRelayOperation(operation)) writeTerminalHookRelay(writer, operation);
  else if (isReceive(operation)) writeGitReceive(writer, operation);
  else writeGitUpload(writer, operation);
}

export function readGitLeaseOutcome(field: 50 | 66 | 121, bytes: Uint8Array): GitLeaseOutcome {
  if (field === 121) return { kind: "terminalHookRelay", value: readTerminalHookRelay(bytes) };
  return field === 50
    ? { kind: "gitUpload", value: readGitUpload(bytes) }
    : { kind: "gitReceive", value: readGitReceive(bytes) };
}

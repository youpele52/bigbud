import type { WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import {
  isSshOwnerTerminalOperation,
  writeSshOwnerTerminalOperation,
  type SshOwnerTerminalOperation,
} from "./sshOwnerClient.codec.terminal.ts";
import {
  readTerminalOutcome,
  type TerminalOutcome,
} from "./sshOwnerClient.codec.terminalOutcome.ts";
import {
  isWorkspaceEntryOperation,
  readWorkspaceEntryOutcome,
  writeWorkspaceEntryOperation,
  type WorkspaceEntryOperation,
  type WorkspaceEntryOutcome,
} from "./sshOwnerClient.codec.workspaceEntry.ts";
import {
  isWorkspacePatchOperation,
  readWorkspacePatchOutcome,
  WORKSPACE_PATCH_REPLY_FIELD,
  writeWorkspacePatchOperation,
  type WorkspacePatchOperation,
  type WorkspacePatchOutcome,
} from "./sshOwnerClient.codec.workspacePatch.ts";
import {
  isSystemStatusOperation,
  readSystemStatusOutcome,
  SYSTEM_STATUS_REPLY_FIELD,
  writeSystemStatusOperation,
  type SystemStatusOperation,
  type SystemStatusOutcome,
} from "./sshOwnerClient.codec.systemStatus.ts";

/**
 * W2 T-term / T-files lane codec: every terminal verb and the session-FS entry
 * verbs (plus the W7 system stats sample, which runs on the same target master)
 * share one encode guard and one reply reader, so the shared codec only routes
 * to this lane.
 */
export type LaneOperation =
  | SshOwnerTerminalOperation
  | WorkspaceEntryOperation
  | WorkspacePatchOperation
  | SystemStatusOperation;
export type LaneOutcome =
  | TerminalOutcome
  | WorkspaceEntryOutcome
  | WorkspacePatchOutcome
  | SystemStatusOutcome;

export function isLaneOperation<O extends { readonly kind: string }>(
  operation: O,
): operation is Extract<O, LaneOperation> {
  return (
    isSshOwnerTerminalOperation(operation) ||
    isWorkspaceEntryOperation(operation) ||
    isWorkspacePatchOperation(operation) ||
    isSystemStatusOperation(operation)
  );
}

export function writeLaneOperation(
  writer: WireWriter,
  operands: WireWriter,
  operation: LaneOperation,
) {
  if (isWorkspaceEntryOperation(operation)) return writeWorkspaceEntryOperation(writer, operation);
  if (isWorkspacePatchOperation(operation)) return writeWorkspacePatchOperation(writer, operation);
  if (isSystemStatusOperation(operation)) return writeSystemStatusOperation(writer);
  return writeSshOwnerTerminalOperation(writer, operands, operation);
}

export function readLaneOutcome(field: number, bytes: Uint8Array): LaneOutcome {
  if (field === SYSTEM_STATUS_REPLY_FIELD) return readSystemStatusOutcome(bytes);
  if (field === WORKSPACE_PATCH_REPLY_FIELD) return readWorkspacePatchOutcome(bytes);
  return field === 73 || field === 74
    ? readWorkspaceEntryOutcome(field, bytes)
    : readTerminalOutcome(field, bytes);
}

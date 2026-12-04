import { decodeMessage, WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { validTransferStageOperand } from "./sshOwnerClient.codec.workspace.ts";
import {
  bytesValue,
  invalid,
  SshOwnerClientOwnerError,
  uintValue,
} from "./sshOwnerClient.codec.wire.ts";

/**
 * E4c patch saves over Direct SSH: Request 220 `workspace_patch`, Reply 120
 * `workspace_patch_state` (v1.workspace_write.proto). Root-relative operands only; the owner
 * compiles every host recipe.
 */
export const WORKSPACE_PATCH_REPLY_FIELD = 120;
/** Inserted bytes one frame carries (the owner sends the host 1 MiB parts). */
export const MAX_WORKSPACE_PATCH_FRAME_BYTES = 48 * 1024;
const MAX_EDITS = 1024;

export const WORKSPACE_PATCH_STEPS = [
  "begin",
  "part",
  "compose",
  "commit",
  "status",
  "abort",
] as const;
export type WorkspacePatchStep = (typeof WORKSPACE_PATCH_STEPS)[number];

export const WORKSPACE_PATCH_REFUSALS = [
  "none",
  "conflict",
  "insufficientSpace",
  "hardLinked",
  "fileNotWritable",
  "folderNotWritable",
  "extendedAttributes",
  "foreignOwner",
  "uploadUnknown",
  "outOfOrder",
  "patchMismatch",
  "hostToolUnavailable",
  "outcomeUnknown",
  "notRegular",
  "busy",
  "invalid",
  "tooManySaves",
] as const;
export type WorkspacePatchRefusal = (typeof WORKSPACE_PATCH_REFUSALS)[number];

export interface WorkspacePatchEdit {
  readonly offset: number;
  readonly deleteLength: number;
  readonly insertLength: number;
}

export interface WorkspacePatchBinding {
  readonly baseSha256: Uint8Array;
  readonly baseSize: number;
  readonly resultSha256: Uint8Array;
  readonly resultSize: number;
  readonly edits: ReadonlyArray<WorkspacePatchEdit>;
}

export interface WorkspacePatchOperation {
  readonly kind: "workspacePatch";
  readonly workspaceRoot: string;
  readonly relativePath: string;
  readonly step: WorkspacePatchStep;
  /** 16 bytes issued by `begin`; with `begin`, re-attach to that upload. */
  readonly uploadId?: Uint8Array;
  /** `begin` only. */
  readonly binding?: WorkspacePatchBinding;
  /** `part` only. */
  readonly offset?: number;
  readonly data?: Uint8Array;
  readonly transferStage?: boolean;
}

export interface WorkspacePatchState {
  readonly uploadId: Uint8Array;
  /** 1 uploading, 2 composing, 3 composed, 4 committed, 5 aborted. */
  readonly state: number;
  readonly received: number;
  readonly composed: number;
  readonly refusal: WorkspacePatchRefusal;
  /** Lowercase hex, when the host reported it (conflict). */
  readonly currentSha256?: string;
  /** Lowercase hex; committed only. */
  readonly resultSha256?: string;
}

export type WorkspacePatchOutcome = { kind: "workspacePatchState"; value: WorkspacePatchState };

export function isWorkspacePatchOperation<O extends { readonly kind: string }>(
  operation: O,
): operation is Extract<O, WorkspacePatchOperation> {
  return operation.kind === "workspacePatch";
}

const validRoot = (root: string) =>
  root.startsWith("/") && !root.includes("\0") && Buffer.byteLength(root) <= 4096;
const safe = (value: number) => Number.isSafeInteger(value) && value >= 0;

function writeBinding(operands: WireWriter, binding: WorkspacePatchBinding) {
  const { baseSha256, resultSha256, edits } = binding;
  if (
    baseSha256.byteLength !== 32 ||
    resultSha256.byteLength !== 32 ||
    !safe(binding.baseSize) ||
    !safe(binding.resultSize) ||
    edits.length > MAX_EDITS
  )
    throw new SshOwnerClientOwnerError("invalidOperands");
  operands.fieldBytes(5, baseSha256);
  operands.fieldUint(6, binding.baseSize);
  operands.fieldBytes(7, resultSha256);
  operands.fieldUint(8, binding.resultSize);
  for (const edit of edits) {
    if (!safe(edit.offset) || !safe(edit.deleteLength) || !safe(edit.insertLength))
      throw new SshOwnerClientOwnerError("invalidOperands");
    const element = new WireWriter();
    element.fieldUint(1, edit.offset);
    element.fieldUint(2, edit.deleteLength);
    element.fieldUint(3, edit.insertLength);
    operands.fieldRepeatedMessage(9, element.finish());
  }
}

export function writeWorkspacePatchOperation(
  writer: WireWriter,
  operation: WorkspacePatchOperation,
) {
  const step = WORKSPACE_PATCH_STEPS.indexOf(operation.step) + 1;
  const id = operation.uploadId;
  if (
    !validRoot(operation.workspaceRoot) ||
    !validTransferStageOperand(operation.relativePath, operation.transferStage === true) ||
    step < 1 ||
    (id !== undefined && id.byteLength !== 16) ||
    (id === undefined && operation.step !== "begin")
  )
    throw new SshOwnerClientOwnerError("invalidOperands");
  const operands = new WireWriter();
  operands.fieldString(1, operation.workspaceRoot);
  operands.fieldString(2, operation.relativePath);
  operands.fieldUint(3, step);
  if (id) operands.fieldBytes(4, id);
  if (operation.transferStage === true) operands.fieldUint(12, 1);
  if (operation.step === "begin") {
    if (!operation.binding) throw new SshOwnerClientOwnerError("invalidOperands");
    writeBinding(operands, operation.binding);
  }
  if (operation.step === "part") {
    const data = operation.data ?? new Uint8Array();
    const offset = operation.offset ?? -1;
    if (data.byteLength < 1 || data.byteLength > MAX_WORKSPACE_PATCH_FRAME_BYTES || !safe(offset))
      throw new SshOwnerClientOwnerError("invalidOperands");
    operands.fieldUint(10, offset);
    operands.fieldBytes(11, data);
  }
  writer.fieldRepeatedMessage(220, operands.finish());
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

export function readWorkspacePatchOutcome(bytes: Uint8Array): WorkspacePatchOutcome {
  let uploadId: Uint8Array = new Uint8Array();
  const numbers: (number | undefined)[] = [];
  let current: Uint8Array | undefined;
  let result: Uint8Array | undefined;
  decodeMessage(bytes, (tag, wire, reader) => {
    if (tag === 1) uploadId = bytesValue(wire, reader);
    else if (tag >= 2 && tag <= 5) numbers[tag] = uintValue(wire, reader);
    else if (tag === 6) current = bytesValue(wire, reader);
    else if (tag === 7) result = bytesValue(wire, reader);
    else reader.skip(wire);
  });
  const refusal = WORKSPACE_PATCH_REFUSALS[numbers[5] ?? 0];
  const [state, received, composed] = [numbers[2] ?? 0, numbers[3] ?? 0, numbers[4] ?? 0];
  const digest = (value: Uint8Array | undefined) =>
    value === undefined || value.byteLength === 0
      ? undefined
      : value.byteLength === 32
        ? hex(value)
        : invalid();
  if (
    !refusal ||
    (uploadId.byteLength !== 0 && uploadId.byteLength !== 16) ||
    state > 5 ||
    !safe(received) ||
    !safe(composed)
  )
    return invalid();
  const currentSha256 = digest(current);
  const resultSha256 = digest(result);
  return {
    kind: "workspacePatchState",
    value: {
      uploadId,
      state,
      received,
      composed,
      refusal,
      ...(currentSha256 ? { currentSha256 } : {}),
      ...(resultSha256 ? { resultSha256 } : {}),
    },
  };
}

import { isLocalExecutionTargetId } from "@bigbud/contracts/core/baseSchemas";
import type {
  ProjectFileEditCapability,
  ProjectFileEditReadOnlyReason,
} from "@bigbud/contracts/workspace/project";
import { MAX_EDIT_BYTES } from "./fileEditDrafts.state";

interface FileEditPreviewInput {
  executionTargetId?: string | undefined;
  sha256: string | null;
  sizeBytes: number | null;
  truncated: boolean;
  /** Server-reported support; when absent (older server) the target ID is used instead. */
  edit?: ProjectFileEditCapability | null | undefined;
}

export function isDirectSshTargetId(executionTargetId: string | undefined): boolean {
  return (
    executionTargetId?.startsWith("ssh:") === true &&
    new URLSearchParams(executionTargetId.slice(4)).get("transport") === "direct-ssh"
  );
}

/** Pre-capability servers: local targets and remote-agent SSH targets support guarded writes. */
function targetSupportsGuardedWrites(executionTargetId: string | undefined): boolean {
  const agent =
    executionTargetId?.startsWith("ssh:") &&
    new URLSearchParams(executionTargetId.slice(4)).get("transport") === "agent";
  return isLocalExecutionTargetId(executionTargetId) || agent === true;
}

/** Full reads can reconcile retained drafts even when the disk file exceeds the edit limit. */
export function canReconcileFilePreview(input: FileEditPreviewInput): boolean {
  const { executionTargetId, sha256, sizeBytes, truncated, edit } = input;
  const supported = edit ? edit.mode === "guarded" : targetSupportsGuardedWrites(executionTargetId);
  return (
    supported &&
    typeof sha256 === "string" &&
    /^[a-f0-9]{64}$/.test(sha256) &&
    sizeBytes !== null &&
    sizeBytes >= 0 &&
    !truncated
  );
}

/**
 * The largest file a save may write: the backend's cap for patch saves (E4c: 1 GiB on the
 * agent, 256 MiB over Direct SSH, in practice bounded by the 128 MiB text the app receives),
 * otherwise the whole-file UTF-8 limit.
 */
export function fileSaveLimit(edit: ProjectFileEditCapability | null | undefined): number {
  if (!edit) return MAX_EDIT_BYTES;
  return edit.patch === true ? edit.maxBytes : Math.min(edit.maxBytes, MAX_EDIT_BYTES);
}

/** Editing requires a transport with conditional writes and a bounded, verified text file. */
export function canEditFilePreview(input: FileEditPreviewInput): boolean {
  const limit = fileSaveLimit(input.edit);
  return canReconcileFilePreview(input) && input.sizeBytes !== null && input.sizeBytes <= limit;
}

/** A server reason, or `tooLargeToSave`: a full, saveable file over the current save limit. */
export type FileEditReadOnlyReason = ProjectFileEditReadOnlyReason | "tooLargeToSave";

/** Why a file is read only, when the server said so or the transport is known to lack saves. */
export function fileEditReadOnlyReason(input: {
  executionTargetId?: string | undefined;
  edit?: ProjectFileEditCapability | null | undefined;
  sizeBytes?: number | null | undefined;
}): FileEditReadOnlyReason | null {
  const { edit, sizeBytes } = input;
  if (edit?.mode === "readOnly") return edit.reason ?? "unsupportedTarget";
  if (edit)
    return typeof sizeBytes === "number" && sizeBytes > fileSaveLimit(edit)
      ? "tooLargeToSave"
      : null;
  return isDirectSshTargetId(input.executionTargetId) ? "directSshPendingOwner" : null;
}

/** `256 MiB`, `512 KiB`: limits are whole units. */
export function formatSizeLimit(bytes: number): string {
  for (const [unit, size] of [
    ["GiB", 1024 ** 3],
    ["MiB", 1024 ** 2],
    ["KiB", 1024],
  ] as const) {
    if (bytes >= size && bytes % size === 0) return `${bytes / size} ${unit}`;
  }
  return `${bytes} bytes`;
}

/** The read-only copy, naming the limit that applied when there is one. */
export function fileEditReadOnlyCopy(
  reason: FileEditReadOnlyReason,
  edit?: ProjectFileEditCapability | null,
): string {
  if (reason === "tooLarge" && edit?.limitBytes)
    return `This file is larger than ${formatSizeLimit(edit.limitBytes)}, the most that opens whole here. Only its start is shown, read only.`;
  if (reason === "tooLargeToSave")
    return `This file is larger than ${formatSizeLimit(fileSaveLimit(edit))}, the most that can be saved here, so it's read only.`;
  return FILE_EDIT_READ_ONLY_COPY[reason];
}

export const FILE_EDIT_READ_ONLY_COPY: Record<ProjectFileEditReadOnlyReason, string> = {
  directSshPendingOwner:
    "Direct SSH files can't be edited yet. Switch this project to the remote agent transport to edit.",
  agentTooOld: "This host's remote agent is too old to save files. Update the agent to edit.",
  ownerUnavailable: "Editing is unavailable because the remote connection owner isn't running.",
  unsupportedTarget: "Editing isn't supported for this location.",
  nameNotUtf8: "This file's name isn't valid UTF-8, so it opens read only here.",
  fileNotWritable: "You don't have permission to change this file.",
  folderNotWritable:
    "You can't save here: the folder isn't writable, so the file can't be replaced safely.",
  tooLarge: "This file is too large to open whole here. Only its start is shown, read only.",
  binary: "This is a binary file, so it isn't shown as text.",
  encodingNotSaveable:
    "This file's text can't be saved back in its own encoding byte for byte here, so it's read only.",
  encodingUnknown:
    "This file's text encoding couldn't be identified, so it isn't shown. Choose one with Reopen with encoding.",
  encodingInvalid:
    "This file isn't valid text in the chosen encoding, so it isn't shown. Choose another encoding.",
  fileChanging:
    "This file kept changing while it was being read, so only its start is shown, read only. Reload to try again.",
};

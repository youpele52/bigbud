import type {
  ProjectFileEditCapability,
  ProjectFileEditReadOnlyReason,
} from "@bigbud/contracts/workspace/project.ts";

import { isLocalExecutionTarget } from "../executionTargets.ts";

/** Largest UTF-8 draft a guarded editor save may send; shared by local and agent backends. */
export const FILE_EDIT_MAX_BYTES = 512 * 1024;

export const guardedFileEdit: ProjectFileEditCapability = {
  mode: "guarded",
  maxBytes: FILE_EDIT_MAX_BYTES,
};

export const readOnlyFileEdit = (
  reason: ProjectFileEditReadOnlyReason,
): ProjectFileEditCapability => ({ mode: "readOnly", maxBytes: 0, reason });

/**
 * Editing support of the in-process (local) workspace backend. Remote targets that reach this
 * backend use legacy SSH, which cannot perform guarded writes; direct SSH editing waits for the
 * Rust SSH owner (remote file editing plan, E2/E3).
 */
export function localBackendFileEdit(
  executionTargetId: string | undefined,
): ProjectFileEditCapability {
  if (isLocalExecutionTarget(executionTargetId)) return guardedFileEdit;
  return readOnlyFileEdit(
    executionTargetId?.startsWith("ssh:") ? "directSshPendingOwner" : "unsupportedTarget",
  );
}

const MAX_EDIT_COMPONENT_BYTES = 255;
const MAX_EDIT_PATH_BYTES = 4_095;
// ASCII-only case folding, like the owner and agent: `.BigBud-` is reserved too.
const RESERVED_NAME = /^\.bigbud-/i;
// UTF-8 encoding would silently replace an unpaired UTF-16 surrogate.
const UNPAIRED_SURROGATE = /[\uD800-\uDFFF]/u;

/**
 * D10: any POSIX name is editable (spaces, quotes, `$`, newlines, a leading `-`, any Unicode as
 * stored, NFC and NFD alike). Refused: an empty, `.` or `..` component, NUL, a backslash, a component over
 * 255 UTF-8 bytes, the reserved `.bigbud-` prefix, and a path over 4095 bytes. The owner and the
 * agent apply the same rules before touching the host.
 */
export function isEditableRelativePath(path: string): boolean {
  return (
    !path.includes("\0") &&
    // A backslash is a separator on Windows; no transport addresses such a name.
    !path.includes("\\") &&
    !UNPAIRED_SURROGATE.test(path) &&
    Buffer.byteLength(path) <= MAX_EDIT_PATH_BYTES &&
    path
      .split("/")
      .every(
        (part) =>
          part.length > 0 &&
          part !== "." &&
          part !== ".." &&
          Buffer.byteLength(part) <= MAX_EDIT_COMPONENT_BYTES &&
          !RESERVED_NAME.test(part),
      )
  );
}

/** The host-side write check from a whole-file read (E4a); `undefined` claims nothing. */
export interface HostWriteAccess {
  readonly fileWritable?: boolean | undefined;
  readonly folderWritable?: boolean | undefined;
}

/** A read-only capability when the host said the file or its folder can't be written. */
export function hostWriteAccessReadOnly(
  access: HostWriteAccess,
): ProjectFileEditCapability | undefined {
  if (access.fileWritable === false) return readOnlyFileEdit("fileNotWritable");
  if (access.folderWritable === false) return readOnlyFileEdit("folderNotWritable");
  return undefined;
}

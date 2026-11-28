import type {
  ProjectReadFilePreviewResult,
  ProjectWriteFileInput,
} from "@bigbud/contracts/workspace/project.ts";
import * as Effect from "effect/Effect";
import type { GuardedWriteResult } from "../ssh/sshOwnerPickerProof.codec.guardedWrite.ts";
import type { WorkspacePatchState } from "../ssh/sshOwnerPickerProof.codec.workspacePatch.ts";
import { savePatch } from "../workspace/WorkspaceFilePatch.save.ts";
import {
  DIRECT_SSH_PATCH_MAX_BYTES,
  makeOwnerPatchPort,
  type OwnerPatchStep,
} from "./wsSshOwnerProduction.workspace.patch.ts";
import { MAX_GUARDED_WRITE_BYTES } from "../ssh/sshOwnerPickerProof.guardedWriteStage.ts";
import { RemoteTargetDisconnectedError } from "../ssh/sshTargetDisconnects.ts";
import { WorkspaceFileSystemError } from "../workspace/Services/WorkspaceFileSystem.ts";
import {
  isEditableRelativePath,
  readOnlyFileEdit,
} from "../workspace-runtime/fileEditCapability.ts";

export interface SelectedGuardedWorkspaceWrite {
  /** Provided only by a qualified, exact-scope dev composition with durable intent. */
  readonly apply: (input: {
    readonly relativePath: string;
    readonly operationId: string;
    readonly baseSha256: string;
    readonly contents: Uint8Array;
    /** The caller's cancellation: it reaches the target's connection waits and the queue. */
    readonly signal?: AbortSignal;
  }) => Promise<GuardedWriteResult>;
  /** E4c: one patch-save step on the target's own owner lane (production owners). */
  readonly patch?: (
    relativePath: string,
    step: OwnerPatchStep,
    signal?: AbortSignal,
  ) => Promise<WorkspacePatchState>;
  /**
   * Whether the target's owner announced `workspace.patch` (review finding 16). Absent: a
   * binding whose `patch` needs no negotiation (fixtures).
   */
  readonly patchSupported?: (signal?: AbortSignal) => Promise<boolean>;
}

/** Whether patch saves may be offered and sent through `guarded` (never throws). */
export async function guardedPatchSupported(
  guarded: SelectedGuardedWorkspaceWrite | undefined,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!guarded?.patch) return false;
  if (!guarded.patchSupported) return true;
  return guarded.patchSupported(signal).catch(() => false);
}

const sha256 = (value: string | undefined) => value?.length === 64 && !/[^0-9a-f]/.test(value);
/**
 * The edit capability of a Direct SSH preview. A read-only verdict from the read (the host
 * says the file or its folder isn't writable, or E4b: too large, binary, a decode a save
 * can't write back) wins; otherwise the file is editable when a guarded write is bound and
 * the full, hashed text has a D10-editable name. E4c: an owner lane with patch saves edits
 * any lossless text up to 256 MiB in its own encoding; without it only UTF-8 saves whole (at
 * most 512 KiB), so another encoding stays read only.
 */
export function guardedPreview(
  preview: ProjectReadFilePreviewResult,
  guarded: SelectedGuardedWorkspaceWrite | undefined,
  patchSupported = guarded?.patch !== undefined && guarded.patchSupported === undefined,
): ProjectReadFilePreviewResult {
  if (preview.edit?.mode === "readOnly" || !guarded || !sha256(preview.sha256) || preview.truncated)
    return preview;
  if (!isEditableRelativePath(preview.relativePath))
    return { ...preview, edit: readOnlyFileEdit("unsupportedTarget") };
  if (guarded.patch && patchSupported)
    return {
      ...preview,
      edit: { mode: "guarded", maxBytes: DIRECT_SSH_PATCH_MAX_BYTES, patch: true },
    };
  const utf8 = (preview.textFormat?.encoding ?? "utf-8") === "utf-8";
  return {
    ...preview,
    edit: utf8
      ? { mode: "guarded", maxBytes: MAX_GUARDED_WRITE_BYTES }
      : readOnlyFileEdit("encodingNotSaveable"),
  };
}

export const writeGuardedDevWorkspaceFile = Effect.fn("WsSshOwnerWorkspace.guardedWrite")(
  function* (
    input: ProjectWriteFileInput,
    relativePath: string,
    guarded: SelectedGuardedWorkspaceWrite,
  ) {
    const error = (
      detail: string,
      options: Partial<
        Pick<WorkspaceFileSystemError, "conflict" | "currentSha256" | "writeDisposition">
      > = {},
    ) =>
      new WorkspaceFileSystemError({
        cwd: input.cwd,
        relativePath,
        operation: "workspaceFileSystem.writeFileExpectedHashRemote",
        detail,
        retryable: false,
        writeDisposition: "not-dispatched",
        ...options,
      });
    const { expectedSha256, operationId } = input;
    if (input.patch !== undefined) {
      const run = guarded.patch;
      const supported = yield* Effect.promise(() => guardedPatchSupported(guarded));
      if (!run || !supported) return yield* error("This SSH owner can't save patches.");
      if (!isEditableRelativePath(relativePath))
        return yield* error("This file's name can't be saved here.");
      const patch = input.patch;
      return yield* savePatch({
        input,
        relativePath,
        operation: "workspaceFileSystem.writeFileExpectedHashRemote",
        maxBytes: DIRECT_SSH_PATCH_MAX_BYTES,
        port: (signal) =>
          makeOwnerPatchPort({
            run: (step) => run(relativePath, step, signal),
            binding: {
              baseSha256: expectedSha256 ?? "",
              baseSize: patch.baseSize,
              resultSha256: patch.resultSha256,
              resultSize: patch.resultSize,
              edits: patch.edits,
            },
          }),
      });
    }
    if (
      !expectedSha256 ||
      !sha256(expectedSha256) ||
      !operationId ||
      !isEditableRelativePath(relativePath)
    )
      return yield* error("A guarded save requires an exact file, version hash and operation ID.");
    if (
      input.contents.length > MAX_GUARDED_WRITE_BYTES ||
      input.contents.includes("\0") ||
      /[\uD800-\uDFFF]/u.test(input.contents)
    )
      return yield* error("The guarded save requires UTF-8 text of at most 512 KiB.");
    const contents = new TextEncoder().encode(input.contents);
    if (contents.byteLength > MAX_GUARDED_WRITE_BYTES)
      return yield* error("The guarded save requires UTF-8 text of at most 512 KiB.");
    const result = yield* Effect.tryPromise({
      try: (signal) =>
        guarded.apply({ relativePath, operationId, baseSha256: expectedSha256, contents, signal }),
      catch: (cause) =>
        cause instanceof RemoteTargetDisconnectedError
          ? error("The SSH workspace is disconnected.")
          : error("The guarded save could not be confirmed.", { writeDisposition: "unknown" }),
    });
    if (result.kind === "saved") return { relativePath, resultSha256: result.resultSha256 };
    if (result.kind === "conflict")
      return yield* error("Workspace file changed since it was read.", {
        conflict: true,
        writeDisposition: "terminal",
        ...(result.currentSha256 ? { currentSha256: result.currentSha256 } : {}),
      });
    return yield* error("The guarded save did not return a successful receipt.", {
      writeDisposition: result.kind,
    });
  },
);

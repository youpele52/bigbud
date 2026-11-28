/**
 * E4c: one patch save as the Files runtime sees it, the same for the agent and Direct SSH.
 * Checks the request before anything is dispatched, runs `runPatchSave` on the transport's
 * port, records progress for the app, and maps the outcome to a result or a typed
 * `WorkspaceFileSystemError` (conflict with the host's hash, a host refusal with its reason,
 * or an unknown outcome the app resolves by reading back).
 *
 * @module WorkspaceFilePatch.save
 */
import type {
  ProjectWriteFileInput,
  ProjectWriteFileResult,
} from "@bigbud/contracts/workspace/project.ts";
import type {
  ProjectWriteFilePatch,
  ProjectWriteFileRefusal,
} from "@bigbud/contracts/workspace/projectWritePatch.ts";
import { Effect } from "effect";

import { WorkspaceFileSystemError } from "./Services/WorkspaceFileSystem.ts";
import {
  PRECOMMIT_REFUSALS,
  runPatchSave,
  type PatchPort,
  type PatchRefusal,
} from "./WorkspaceFilePatch.ts";
import { finishPatchProgress, recordPatchProgress } from "./WorkspaceFilePatch.progress.ts";
import {
  acquirePatchMemory,
  PatchServerBusyError,
  takePatchUpload,
} from "./WorkspaceFilePatch.upload.ts";

const SHA256 = /^[a-f0-9]{64}$/;
export const PATCH_MAX_EDITS = 1024;

/** What the app is told for each refusal (the reason also travels typed). */
export const PATCH_REFUSAL_COPY: Record<ProjectWriteFileRefusal, string> = {
  insufficientSpace: "Not enough free space on the host to save this file.",
  hardLinked: "This file has other hard links, and saving would separate them, so it wasn't saved.",
  fileNotWritable: "You don't have permission to change this file.",
  folderNotWritable: "The file's folder isn't writable, so it can't be replaced safely.",
  extendedAttributes:
    "This file has an ACL or extended attributes that saving would drop, so it wasn't saved.",
  foreignOwner:
    "This file belongs to another user or group, and saving would change that, so it wasn't saved.",
  notRegular: "This isn't a regular file, so it can't be saved here.",
  busy: "Another save of this file is in progress. Try again in a moment.",
  hostToolUnavailable:
    "The host is missing a tool saving needs (sha256sum, shasum or openssl, df and stat).",
  tooLarge: "This file is too large to save here.",
  serverBusy: "The server is busy with other large saves. Try again in a moment.",
  tooManySaves: "Too many saves are running on this host. Try again in a moment.",
};

const wireRefusal = (refusal: PatchRefusal): ProjectWriteFileRefusal | undefined =>
  (PRECOMMIT_REFUSALS as ReadonlySet<string>).has(refusal)
    ? (refusal as ProjectWriteFileRefusal)
    : undefined;

export interface CheckedPatch {
  readonly baseSha256: string;
  readonly operationId: string;
  readonly patch: ProjectWriteFilePatch;
  /** Every edit's insert length, added up. */
  readonly insertedLength: number;
}

/** The request's patch, checked; a string says why it can't be sent. */
export function checkPatchInput(
  input: ProjectWriteFileInput,
  maxBytes: number,
): CheckedPatch | string {
  const { patch, expectedSha256, operationId } = input;
  if (!patch) return "A patch save needs its edits.";
  if (!expectedSha256 || !SHA256.test(expectedSha256) || !SHA256.test(patch.resultSha256))
    return "A patch save needs the base and result SHA-256.";
  if (!operationId) return "A patch save needs an operation id.";
  if (input.contents !== "" || input.createOnly) return "A patch save carries only its edits.";
  const sizes = [patch.baseSize, patch.resultSize];
  if (!sizes.every((size) => Number.isSafeInteger(size) && size >= 0))
    return "A patch save needs whole sizes.";
  if (patch.baseSize > maxBytes || patch.resultSize > maxBytes)
    return "This file is too large to save here.";
  if (patch.edits.length > PATCH_MAX_EDITS) return "Too many edits in one save.";
  if (patch.insertedUpload && patch.inserted !== "")
    return "A patch save sends its inserted bytes inline or as an upload, not both.";
  let end = 0;
  let deleted = 0;
  let insertedTotal = 0;
  for (const edit of patch.edits) {
    const parts = [edit.offset, edit.deleteLength, edit.insertLength];
    if (!parts.every((part) => Number.isSafeInteger(part) && part >= 0)) return "Invalid edit.";
    if (edit.offset < end || edit.offset + edit.deleteLength > patch.baseSize)
      return "Edits must be ordered, apart and inside the file.";
    if (edit.deleteLength === 0 && edit.insertLength === 0) return "Empty edit.";
    end = edit.offset + edit.deleteLength;
    deleted += edit.deleteLength;
    insertedTotal += edit.insertLength;
  }
  if (patch.baseSize - deleted + insertedTotal !== patch.resultSize)
    return "The edits don't produce the declared size.";
  return { baseSha256: expectedSha256, operationId, patch, insertedLength: insertedTotal };
}

/** The save's inserted bytes and the memory they hold (released when the save ends). */
async function insertedBytes(
  checked: CheckedPatch,
  signal: AbortSignal,
): Promise<{ readonly bytes: Uint8Array; readonly release: () => void } | string> {
  const { patch, operationId, insertedLength } = checked;
  if (patch.insertedUpload) {
    return (
      takePatchUpload(operationId, insertedLength) ??
      "The save's bytes didn't all reach bigbud. Try saving again."
    );
  }
  // A Buffer is a Uint8Array: no second copy of the bytes.
  const bytes = Buffer.from(patch.inserted, "base64");
  if (bytes.byteLength !== insertedLength) return "The inserted bytes don't match the edits.";
  return { bytes, release: await acquirePatchMemory(bytes.byteLength, signal) };
}

/** Runs a checked patch save on `port` and maps the outcome (see the module comment). */
export const savePatch = Effect.fn("WorkspaceFilePatch.save")(function* (request: {
  readonly input: ProjectWriteFileInput;
  readonly relativePath: string;
  readonly operation: string;
  readonly maxBytes: number;
  readonly port: (signal: AbortSignal) => PatchPort;
}) {
  const { input, relativePath, operation } = request;
  const error = (
    detail: string,
    options: Partial<
      Pick<
        WorkspaceFileSystemError,
        "conflict" | "currentSha256" | "writeDisposition" | "refusal" | "cause"
      >
    > = {},
  ) =>
    new WorkspaceFileSystemError({
      cwd: input.cwd,
      relativePath,
      operation,
      detail,
      retryable: false,
      writeDisposition: "not-dispatched",
      ...options,
    });
  const checked = checkPatchInput(input, request.maxBytes);
  if (typeof checked === "string") return yield* error(checked);
  const { operationId, patch } = checked;
  // The held bytes are acquired and released as one unit (second review, finding 2): the
  // acquisition is uninterruptible, so a budget admission or an upload taken just as the
  // request is interrupted is still released.
  const outcome = yield* Effect.acquireUseRelease(
    Effect.tryPromise({
      try: (signal) => insertedBytes(checked, signal),
      catch: (cause) =>
        cause instanceof PatchServerBusyError
          ? error(PATCH_REFUSAL_COPY.serverBusy, { refusal: "serverBusy", cause })
          : error(cause instanceof Error ? cause.message : "The save could not be sent.", {
              cause,
            }),
    }),
    (held) =>
      typeof held === "string"
        ? error(held).asEffect()
        : Effect.tryPromise({
            try: (signal) =>
              runPatchSave(request.port(signal), {
                inserted: held.bytes,
                resultSha256: patch.resultSha256,
                resultSize: patch.resultSize,
                signal,
                onProgress: (phase, done, total) =>
                  recordPatchProgress(operationId, phase, done, total),
              }).finally(() => finishPatchProgress(operationId)),
            catch: (cause) =>
              error(cause instanceof Error ? cause.message : "The save could not be sent.", {
                cause,
              }),
          }),
    (held) => Effect.sync(() => (typeof held === "string" ? undefined : held.release())),
  );
  switch (outcome.kind) {
    case "saved":
      return { relativePath, resultSha256: outcome.resultSha256 } satisfies ProjectWriteFileResult;
    case "conflict":
      return yield* error("Workspace file changed since it was read.", {
        conflict: true,
        writeDisposition: "terminal",
        ...(outcome.currentSha256 ? { currentSha256: outcome.currentSha256 } : {}),
      });
    case "refused": {
      const refusal = wireRefusal(outcome.refusal);
      return yield* refusal
        ? error(PATCH_REFUSAL_COPY[refusal], { refusal, writeDisposition: "terminal" })
        : error("The host refused the save; nothing was written.", {
            writeDisposition: "terminal",
          });
    }
    case "failed":
      return yield* error(outcome.detail, { cause: outcome.cause });
    case "unknown":
      return yield* error("The save may have reached the host.", {
        writeDisposition: "unknown",
        cause: outcome.cause,
      });
  }
});

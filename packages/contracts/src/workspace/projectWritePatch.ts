/**
 * E4c patch saves: the patch, the upload that carries large inserted bytes to the server in
 * parts, the host's typed refusals and the progress the app polls.
 *
 * @module projectWritePatch
 */
import { Schema } from "effect";

import { TrimmedNonEmptyString } from "../core/baseSchemas";

const MiB = 1024 * 1024;
/** Inserted bytes a patch may carry inline; more travel through `projects.writeFileUpload`. */
export const PROJECT_WRITE_PATCH_INLINE_MAX_BYTES = 1 * MiB;
/**
 * The most inserted bytes one patch save may carry (the server's whole patch memory budget).
 * A save inserting more is refused before anything is sent; the result itself may still be up
 * to the transport's cap, since unchanged bytes are copied on the host.
 */
export const PROJECT_WRITE_PATCH_MAX_INSERTED_BYTES = 512 * MiB;
/** Bytes per `projects.writeFileUpload` part (about 5.6 MB of base64 per message). */
export const PROJECT_WRITE_UPLOAD_PART_BYTES = 4 * MiB;
const base64Chars = (bytes: number) => Math.ceil(bytes / 3) * 4;

const OperationId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));

/** One edit of a patch save, in bytes of the base the caller read (E4c). */
export const ProjectWriteFilePatchEdit = Schema.Struct({
  offset: Schema.Number,
  deleteLength: Schema.Number,
  insertLength: Schema.Number,
});
export type ProjectWriteFilePatchEdit = typeof ProjectWriteFilePatchEdit.Type;

/**
 * E4c patch save: ordered edits against the base (`expectedSha256`, `baseSize` bytes) and the
 * bytes they insert, already in the file's encoding. The host builds the result beside the
 * target and commits it only when it hashes to `resultSha256` and the target still holds the
 * base.
 */
export const ProjectWriteFilePatch = Schema.Struct({
  baseSize: Schema.Number,
  resultSha256: Schema.String,
  resultSize: Schema.Number,
  edits: Schema.Array(ProjectWriteFilePatchEdit),
  /** Base64 of every edit's inserted bytes, concatenated in order (inline saves only). */
  inserted: Schema.String.check(
    Schema.isMaxLength(base64Chars(PROJECT_WRITE_PATCH_INLINE_MAX_BYTES)),
  ),
  /**
   * The inserted bytes were sent first through `projects.writeFileUpload` under this save's
   * operation id; `inserted` is then empty.
   */
  insertedUpload: Schema.optional(Schema.Boolean),
});
export type ProjectWriteFilePatch = typeof ProjectWriteFilePatch.Type;

/**
 * One part of a patch save's inserted bytes, sent before the save (E4c review finding 1). The
 * server holds what it received for the operation; a part may start anywhere up to that (a part
 * whose reply was lost is simply sent again) and the reply says how much is held, so after a
 * reconnect the next part starts there. `abort` drops the upload.
 */
export const ProjectWriteFileUploadInput = Schema.Struct({
  operationId: OperationId,
  /** The save's target, so the upload is capped by what that backend takes. */
  executionTargetId: Schema.optional(Schema.String),
  /** Every inserted byte of the save; fixed for the upload. */
  totalBytes: Schema.Number,
  offset: Schema.Number,
  /** Base64, at most `PROJECT_WRITE_UPLOAD_PART_BYTES` bytes. */
  data: Schema.String.check(Schema.isMaxLength(base64Chars(PROJECT_WRITE_UPLOAD_PART_BYTES))),
  abort: Schema.optional(Schema.Boolean),
});
export type ProjectWriteFileUploadInput = typeof ProjectWriteFileUploadInput.Type;

export const ProjectWriteFileUploadResult = Schema.Struct({
  /** Bytes the server holds from offset 0. */
  received: Schema.Number,
});
export type ProjectWriteFileUploadResult = typeof ProjectWriteFileUploadResult.Type;

/** Why a save was refused before anything was written (E4c, D16). */
export const ProjectWriteFileRefusal = Schema.Literals([
  "insufficientSpace",
  "hardLinked",
  "fileNotWritable",
  "folderNotWritable",
  "extendedAttributes",
  "foreignOwner",
  "notRegular",
  "busy",
  "hostToolUnavailable",
  "tooLarge",
  /** The server is holding as many large saves as its memory budget allows. */
  "serverBusy",
  /** The host is running as many patch saves as it takes at once (second review, finding 12). */
  "tooManySaves",
]);
export type ProjectWriteFileRefusal = typeof ProjectWriteFileRefusal.Type;

/** Progress of a large patch save, by its operation id (E4c). */
export const ProjectWriteFileProgressInput = Schema.Struct({ operationId: OperationId });
export type ProjectWriteFileProgressInput = typeof ProjectWriteFileProgressInput.Type;

export const ProjectWriteFileProgress = Schema.Struct({
  /** `idle`: no such save in flight on this server. */
  phase: Schema.Literals(["idle", "uploading", "writing", "committing"]),
  doneBytes: Schema.Number,
  totalBytes: Schema.Number,
});
export type ProjectWriteFileProgress = typeof ProjectWriteFileProgress.Type;

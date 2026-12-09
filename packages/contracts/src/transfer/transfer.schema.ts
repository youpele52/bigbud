import { Schema } from "effect";
import { IsoDateTime, NonNegativeInt } from "../core/baseSchemas";
import { TRANSFER_MAX_FILES_IN_FLIGHT } from "./transfer.limits";

const TransferIdSchema = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{32}$/),
  Schema.isMinLength(32),
  Schema.isMaxLength(32),
);
export const TransferId = TransferIdSchema;
export type TransferId = typeof TransferId.Type;

export const TransferState = Schema.Literals([
  "queued",
  "scanning",
  "running",
  "paused",
  "finalizing",
  "outcomeUnknown",
  "done",
  "doneWithWarnings",
  "failed",
  "cancelling",
  "cancelled",
  "expired",
]);
export type TransferState = typeof TransferState.Type;

export const TransferEndpoint = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("local"),
    path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  }),
  Schema.Struct({
    kind: Schema.Literal("workspace"),
    executionTargetId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
    workspaceRoot: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
    relativePath: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  }),
]);
export type TransferEndpoint = typeof TransferEndpoint.Type;

export const TransferGrant = Schema.Struct({
  operation: Schema.Literals(["upload", "download", "removeHostFiles"]),
  direction: Schema.Literals(["upload", "download", "none"]),
  canonicalLocalPath: Schema.String.check(Schema.isMaxLength(4096)),
  targetId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
  expiryUnixMs: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
  ),
  nonce128: Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/)),
  mac: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
});
export type TransferGrant = typeof TransferGrant.Type;

export const TransferPlacement = Schema.Literals(["tree", "terminalStaging"]);
export type TransferPlacement = typeof TransferPlacement.Type;

export const TransferWarning = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  entryPath: Schema.optional(Schema.String),
});
export type TransferWarning = typeof TransferWarning.Type;

export const TransferPublished = Schema.Struct({
  sourcePath: Schema.String,
  destinationPath: Schema.String,
  renamed: Schema.Boolean,
  kind: Schema.optional(Schema.Literals(["file", "directory"])),
  sizeBytes: Schema.optional(NonNegativeInt),
});
export type TransferPublished = typeof TransferPublished.Type;

export const TransferActiveFile = Schema.Struct({
  index: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  relativePath: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  bytesDone: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  bytesTotal: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  savedByDelta: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  state: Schema.Literals(["scanning", "transferring", "done", "warning", "failed"]),
});
export type TransferActiveFile = typeof TransferActiveFile.Type;

export const TransferSnapshot = Schema.Struct({
  transferId: TransferId,
  state: TransferState,
  direction: Schema.optional(Schema.Literals(["upload", "download"])),
  kind: Schema.optional(Schema.Literals(["agent", "directSsh", "browserUpload"])),
  executionTargetId: Schema.optional(Schema.String),
  activeFiles: Schema.optional(
    Schema.Array(TransferActiveFile).check(Schema.isMaxLength(TRANSFER_MAX_FILES_IN_FLIGHT)),
  ),
  reason: Schema.optional(Schema.String),
  completedAt: Schema.optional(IsoDateTime),
  bytesDone: Schema.Number,
  bytesTotal: Schema.Number,
  filesDone: Schema.Number,
  filesTotal: Schema.Number,
  rateBytesPerSecond: Schema.optional(Schema.Number),
  etaSeconds: Schema.optional(Schema.Number),
  savedByDelta: Schema.Number,
  warnings: Schema.Array(TransferWarning),
  published: Schema.Array(TransferPublished),
  /** Ephemeral subscription marker indicating the terminal history row was hidden. */
  historyHidden: Schema.optional(Schema.Boolean),
});
export type TransferSnapshot = typeof TransferSnapshot.Type;

export const TransferPublishedGrant = Schema.Struct({
  transferId: TransferId,
  canonicalLocalPath: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  destinationRoot: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  expiryUnixMs: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
  ),
  nonce128: Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/)),
  mac: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
});
export type TransferPublishedGrant = typeof TransferPublishedGrant.Type;

export const TransferError = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  retryable: Schema.Boolean,
});
export type TransferError = typeof TransferError.Type;

export const TransferCapabilities = Schema.Struct({
  enabled: Schema.Boolean,
  terminalDrops: Schema.Boolean,
});
export type TransferCapabilities = typeof TransferCapabilities.Type;

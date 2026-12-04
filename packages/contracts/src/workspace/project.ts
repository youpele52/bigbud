import { FilesystemPath } from "./filesystemPath";
import { Schema } from "effect";
import { ExecutionTargetId, PositiveInt, TrimmedNonEmptyString } from "../core/baseSchemas";
import { SshErrorInfo } from "../server/server.sshErrorDetails";
import { ProjectWriteFilePatch, ProjectWriteFileRefusal } from "./projectWritePatch";
import { ProjectFileReopenEncoding, ProjectPreviewTextParts } from "./projectReadPreview";

const PROJECT_SEARCH_ENTRIES_MAX_LIMIT = 200;
const PROJECT_SEARCH_FILE_CONTENTS_MAX_LIMIT = 100;
const PROJECT_WRITE_FILE_PATH_MAX_LENGTH = 512;

export const ProjectSearchEntriesInput = Schema.Struct({
  executionTargetId: Schema.optional(ExecutionTargetId),
  cwd: FilesystemPath,
  query: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  limit: PositiveInt.check(Schema.isLessThanOrEqualTo(PROJECT_SEARCH_ENTRIES_MAX_LIMIT)),
});
export type ProjectSearchEntriesInput = typeof ProjectSearchEntriesInput.Type;

const ProjectEntryKind = Schema.Literals(["file", "directory"]);

export const ProjectEntry = Schema.Struct({
  path: FilesystemPath,
  kind: ProjectEntryKind,
  parentPath: Schema.optional(FilesystemPath),
  /**
   * The remote name is not valid UTF-8, so `path` ends in a readable, lossless escape
   * (`\xHH` per invalid byte, `\\` for a backslash). It is shown read only and never
   * opened, because the escape doesn't name a real file.
   */
  nameNotUtf8: Schema.optional(Schema.Boolean),
});
export type ProjectEntry = typeof ProjectEntry.Type;

/** `agent-update-available`: a managed remote agent without streaming search (legacy walker). */
export const ProjectSearchEntriesNotice = Schema.Literals(["agent-update-available"]);
export type ProjectSearchEntriesNotice = typeof ProjectSearchEntriesNotice.Type;

export const ProjectSearchEntriesResult = Schema.Struct({
  entries: Schema.Array(ProjectEntry),
  truncated: Schema.Boolean,
  notice: Schema.optional(ProjectSearchEntriesNotice),
});
export type ProjectSearchEntriesResult = typeof ProjectSearchEntriesResult.Type;

export class ProjectSearchEntriesError extends Schema.TaggedErrorClass<ProjectSearchEntriesError>()(
  "ProjectSearchEntriesError",
  {
    message: TrimmedNonEmptyString,
    /** SSH reason and specifics when an SSH failure caused it; the message stays value-free. */
    ssh: Schema.optional(SshErrorInfo),
    cause: Schema.optional(Schema.Defect),
  },
) {}

export const ProjectSearchFileContentsInput = Schema.Struct({
  executionTargetId: Schema.optional(ExecutionTargetId),
  cwd: FilesystemPath,
  query: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  limit: PositiveInt.check(Schema.isLessThanOrEqualTo(PROJECT_SEARCH_FILE_CONTENTS_MAX_LIMIT)),
});
export type ProjectSearchFileContentsInput = typeof ProjectSearchFileContentsInput.Type;

export const ProjectFileContentMatch = Schema.Struct({
  path: FilesystemPath,
  line: PositiveInt,
  column: Schema.optional(PositiveInt),
  lineText: Schema.String,
});
export type ProjectFileContentMatch = typeof ProjectFileContentMatch.Type;

/**
 * Why a content search ran on a slower legacy path: `agent-update-available` for a managed agent
 * without streaming search, `use-managed-agent` for a direct-SSH host searched with `rg`.
 */
export const ProjectSearchFileContentsNotice = Schema.Literals([
  "agent-update-available",
  "use-managed-agent",
]);
export type ProjectSearchFileContentsNotice = typeof ProjectSearchFileContentsNotice.Type;

export const ProjectSearchFileContentsResult = Schema.Struct({
  matches: Schema.Array(ProjectFileContentMatch),
  truncated: Schema.Boolean,
  notice: Schema.optional(ProjectSearchFileContentsNotice),
});
export type ProjectSearchFileContentsResult = typeof ProjectSearchFileContentsResult.Type;

export class ProjectSearchFileContentsError extends Schema.TaggedErrorClass<ProjectSearchFileContentsError>()(
  "ProjectSearchFileContentsError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect),
  },
) {}

export const ProjectListDirectoryInput = Schema.Struct({
  executionTargetId: Schema.optional(ExecutionTargetId),
  cwd: FilesystemPath,
  relativePath: Schema.optional(FilesystemPath.check(Schema.isMaxLength(4096))),
});
export type ProjectListDirectoryInput = typeof ProjectListDirectoryInput.Type;

export const ProjectListDirectoryResult = Schema.Struct({
  entries: Schema.Array(ProjectEntry),
});
export type ProjectListDirectoryResult = typeof ProjectListDirectoryResult.Type;

export class ProjectListDirectoryError extends Schema.TaggedErrorClass<ProjectListDirectoryError>()(
  "ProjectListDirectoryError",
  {
    message: TrimmedNonEmptyString,
    /** SSH reason and specifics when an SSH failure caused it; the message stays value-free. */
    ssh: Schema.optional(SshErrorInfo),
    cause: Schema.optional(Schema.Defect),
  },
) {}

export const ProjectDirectoryWatchInput = Schema.Struct({
  executionTargetId: Schema.optional(ExecutionTargetId),
  cwd: FilesystemPath,
  relativePath: Schema.optional(FilesystemPath.check(Schema.isMaxLength(4096))),
});
export type ProjectDirectoryWatchInput = typeof ProjectDirectoryWatchInput.Type;

export const ProjectDirectoryWatchBackend = Schema.Literals(["native", "poll", "directSshPoll"]);
export type ProjectDirectoryWatchBackend = typeof ProjectDirectoryWatchBackend.Type;

export const ProjectDirectoryChangedEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("directoryChanged"),
  relativePath: Schema.String,
  generation: Schema.optional(Schema.Number),
  backend: Schema.optional(ProjectDirectoryWatchBackend),
});
export type ProjectDirectoryChangedEvent = typeof ProjectDirectoryChangedEvent.Type;

export const ProjectDirectoryChangedEventV2 = Schema.Struct({
  version: Schema.Literal(2),
  type: Schema.Literal("directoryChanged"),
  relativePath: Schema.String,
  changedPaths: Schema.Array(Schema.String),
  generation: Schema.Number,
  sequence: Schema.Number,
  backend: Schema.optional(ProjectDirectoryWatchBackend),
});
export type ProjectDirectoryChangedEventV2 = typeof ProjectDirectoryChangedEventV2.Type;

export const ProjectDirectoryRescanRequiredEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("rescanRequired"),
  relativePath: Schema.String,
  generation: Schema.Number,
  reason: Schema.Union([
    Schema.Literal("transportLost"),
    Schema.Literal("agentRestarted"),
    Schema.Literal("leaseExpired"),
    Schema.Literal("overflow"),
  ]),
  backend: Schema.optional(ProjectDirectoryWatchBackend),
});
export type ProjectDirectoryRescanRequiredEvent = typeof ProjectDirectoryRescanRequiredEvent.Type;

export const ProjectDirectoryRescanRequiredEventV2 = Schema.Struct({
  version: Schema.Literal(2),
  type: Schema.Literal("rescanRequired"),
  relativePath: Schema.String,
  generation: Schema.Number,
  sequence: Schema.Number,
  reason: Schema.Union([
    Schema.Literal("transportLost"),
    Schema.Literal("agentRestarted"),
    Schema.Literal("overflow"),
    Schema.Literal("watchInvalidated"),
  ]),
  backend: Schema.optional(ProjectDirectoryWatchBackend),
});
export type ProjectDirectoryRescanRequiredEventV2 =
  typeof ProjectDirectoryRescanRequiredEventV2.Type;

export const ProjectDirectoryWatchEvent = Schema.Union([
  ProjectDirectoryChangedEvent,
  ProjectDirectoryChangedEventV2,
  ProjectDirectoryRescanRequiredEvent,
  ProjectDirectoryRescanRequiredEventV2,
]);
export type ProjectDirectoryWatchEvent = typeof ProjectDirectoryWatchEvent.Type;

export class ProjectDirectoryWatchError extends Schema.TaggedErrorClass<ProjectDirectoryWatchError>()(
  "ProjectDirectoryWatchError",
  {
    message: TrimmedNonEmptyString,
    retryable: Schema.Boolean,
    cause: Schema.optional(Schema.Defect),
  },
) {}

export const ProjectReadFilePreviewInput = Schema.Struct({
  executionTargetId: Schema.optional(ExecutionTargetId),
  cwd: FilesystemPath,
  relativePath: FilesystemPath.check(Schema.isMaxLength(4096)),
  /** E4d: a large text may come back as `textParts` instead of one `contents` string. */
  delivery: Schema.optional(Schema.Literal("parts")),
  /** E4d "Reopen with encoding…": decode strictly with this encoding instead of detecting. */
  encoding: Schema.optional(ProjectFileReopenEncoding),
  /** E4d: `relativePath` names a non-UTF-8 entry by its listing escape (read only). */
  nameEscaped: Schema.optional(Schema.Boolean),
});
export type ProjectReadFilePreviewInput = typeof ProjectReadFilePreviewInput.Type;

export const ProjectFileEditReadOnlyReason = Schema.Literals([
  "directSshPendingOwner",
  "agentTooOld",
  "ownerUnavailable",
  "unsupportedTarget",
  /** The entry's name is not valid UTF-8; it is listed by an escaped name that never opens. */
  "nameNotUtf8",
  /** The host says this identity can't write the file. */
  "fileNotWritable",
  /** The host says the file's folder can't be written, so a guarded save can't replace it. */
  "folderNotWritable",
  /** E4b: above the transport's read limit (`limitBytes`); the preview shows the start only. */
  "tooLarge",
  /** E4b: the file is binary (signature, NULs or control bytes); no text is shown. */
  "binary",
  /**
   * Text a save can't write back byte for byte: a decode that isn't lossless (NEC/IBM
   * duplicates, JIS X 0212), or a non-UTF-8 file on a backend without patch saves (E4c).
   */
  "encodingNotSaveable",
  /** E4b: the text encoding couldn't be identified; "Reopen with encoding…" lets the user pick. */
  "encodingUnknown",
  /** E4b: the file kept changing while it was read (a growing log); its start is shown. */
  "fileChanging",
  /** E4d: the file isn't valid text in the encoding chosen with "Reopen with encoding…". */
  "encodingInvalid",
]);
export type ProjectFileEditReadOnlyReason = typeof ProjectFileEditReadOnlyReason.Type;

/** Whether the composed backend can perform guarded (hash-checked) saves for this file. */
export const ProjectFileEditCapability = Schema.Struct({
  mode: Schema.Literals(["guarded", "readOnly"]),
  maxBytes: Schema.Number,
  reason: Schema.optional(ProjectFileEditReadOnlyReason),
  /** With `tooLarge`: the read limit that applied, in bytes. */
  limitBytes: Schema.optional(Schema.Number),
  /**
   * E4c: the backend takes patch saves (`ProjectWriteFileInput.patch`) up to `maxBytes`, in
   * the file's own encoding. Absent: only whole-file UTF-8 saves (older agents and owners).
   */
  patch: Schema.optional(Schema.Boolean),
});
export type ProjectFileEditCapability = typeof ProjectFileEditCapability.Type;

/** How a previewed file's text is stored on disk (E4b). */
export const ProjectFileTextFormat = Schema.Struct({
  /** WHATWG encoding label, such as `utf-8`, `utf-16le` or `shift_jis`. */
  encoding: Schema.String,
  /** The file starts with a byte order mark. */
  bom: Schema.Boolean,
  lineEnding: Schema.Literals(["lf", "crlf", "cr", "mixed", "none"]),
  /** Whole files: re-encoding the text gives back exactly these bytes (a save may keep it). */
  lossless: Schema.optional(Schema.Boolean),
});
export type ProjectFileTextFormat = typeof ProjectFileTextFormat.Type;

export const ProjectReadFilePreviewResult = Schema.Struct({
  relativePath: FilesystemPath,
  contents: Schema.String,
  sizeBytes: Schema.Number,
  truncated: Schema.Boolean,
  /** Hash of the exact bytes decoded into contents (absent on older servers). */
  sha256: Schema.optional(Schema.String),
  /** Editing support for this file on the composed backend (absent on older servers). */
  edit: Schema.optional(ProjectFileEditCapability),
  /** The detected encoding, byte order mark and line endings, when the text was decoded. */
  textFormat: Schema.optional(ProjectFileTextFormat),
  /** E4d: the text is fetched in parts (`contents` is empty); only with `delivery: "parts"`. */
  textParts: Schema.optional(ProjectPreviewTextParts),
});
export type ProjectReadFilePreviewResult = typeof ProjectReadFilePreviewResult.Type;

export class ProjectReadFilePreviewError extends Schema.TaggedErrorClass<ProjectReadFilePreviewError>()(
  "ProjectReadFilePreviewError",
  {
    message: TrimmedNonEmptyString,
    /** SSH reason and specifics when an SSH failure caused it; the message stays value-free. */
    ssh: Schema.optional(SshErrorInfo),
    cause: Schema.optional(Schema.Defect),
  },
) {}

export const ProjectWriteFileInput = Schema.Struct({
  executionTargetId: Schema.optional(ExecutionTargetId),
  /** Stable caller identity for this write; ambiguous operations must not be replayed. */
  operationId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  cwd: FilesystemPath,
  relativePath: FilesystemPath.check(Schema.isMaxLength(PROJECT_WRITE_FILE_PATH_MAX_LENGTH)),
  contents: Schema.String,
  /** SHA-256 of the version the caller read before editing, when known. */
  expectedSha256: Schema.optional(Schema.String),
  /** Create the file exclusively; fails with `alreadyExists` instead of overwriting. */
  createOnly: Schema.optional(Schema.Boolean),
  /** E4c: a patch save against `expectedSha256`; `contents` is then empty and ignored. */
  patch: Schema.optional(ProjectWriteFilePatch),
});
export type ProjectWriteFileInput = typeof ProjectWriteFileInput.Type;

export const ProjectWriteFileResult = Schema.Struct({
  relativePath: FilesystemPath,
  /** SHA-256 of the bytes now on disk, when the backend reports it. */
  resultSha256: Schema.optional(Schema.String),
});
export type ProjectWriteFileResult = typeof ProjectWriteFileResult.Type;

/** Terminal means settled, not necessarily unchanged; unknown writes must not be replayed. */
export const ProjectWriteFileDisposition = Schema.Literals([
  "not-dispatched",
  "terminal",
  "unknown",
]);
export type ProjectWriteFileDisposition = typeof ProjectWriteFileDisposition.Type;

export class ProjectWriteFileError extends Schema.TaggedErrorClass<ProjectWriteFileError>()(
  "ProjectWriteFileError",
  {
    message: TrimmedNonEmptyString,
    conflict: Schema.optional(Schema.Boolean),
    /** On conflict, SHA-256 of the file on disk; absent when it is missing or unknown. */
    currentSha256: Schema.optional(Schema.String),
    /** A create-only write found the file already present and left it untouched. */
    alreadyExists: Schema.optional(Schema.Boolean),
    /** E4c: the host refused the save before writing anything, and why. */
    refusal: Schema.optional(ProjectWriteFileRefusal),
    writeDisposition: Schema.optional(ProjectWriteFileDisposition),
    /** SSH reason and specifics when an SSH failure caused it; the message stays value-free. */
    ssh: Schema.optional(SshErrorInfo),
    cause: Schema.optional(Schema.Defect),
  },
) {}

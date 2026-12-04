/**
 * E4d companions of `projects.readFilePreview`: large texts delivered in parts, "Reopen with
 * encoding…", and the Direct SSH "changed on disk" stat.
 *
 * @module projectReadPreview
 */
import { Schema } from "effect";

import { ExecutionTargetId, TrimmedNonEmptyString } from "../core/baseSchemas";
import { FilesystemPath } from "./filesystemPath";

/**
 * Encodings "Reopen with encoding…" offers (WHATWG labels). The server decodes strictly with
 * the chosen one; the text is editable only when it re-encodes to exactly the file's bytes
 * and the app can write that encoding back (UTF-8, UTF-16, UTF-32, Shift_JIS, EUC-JP,
 * Windows-1252); every other encoding opens read only.
 */
export const ProjectFileReopenEncoding = Schema.Literals([
  "utf-8",
  "utf-16le",
  "utf-16be",
  "utf-32le",
  "utf-32be",
  "windows-1252",
  "iso-8859-15",
  "macintosh",
  "windows-1250",
  "iso-8859-2",
  "windows-1251",
  "koi8-r",
  "koi8-u",
  "iso-8859-5",
  "ibm866",
  "windows-1253",
  "iso-8859-7",
  "windows-1254",
  "windows-1255",
  "windows-1256",
  "windows-1257",
  "windows-1258",
  "windows-874",
  "shift_jis",
  "euc-jp",
  "gbk",
  "gb18030",
  "big5",
  "euc-kr",
]);
export type ProjectFileReopenEncoding = typeof ProjectFileReopenEncoding.Type;

/**
 * The longest text the app holds as one string: Chromium's current V8 caps strings at
 * 2^28 - 16 UTF-16 units (measured: joining 2^28 characters crashed the renderer instead of
 * throwing). About 256 MiB of ASCII; a longer text opens read only with its start.
 */
export const PROJECT_PREVIEW_TEXT_MAX_CHARS = 2 ** 28 - 16;
/** The size the read-only copy names for that limit. */
export const PROJECT_PREVIEW_TEXT_LIMIT_BYTES = 256 * 1024 * 1024;

/** Most characters one part carries (a JSON reply of at most about 24 MiB). */
export const PROJECT_PREVIEW_PART_MAX_CHARS = 4 * 1024 * 1024;

/**
 * A preview whose text is fetched in parts (`projects.readFilePreviewPart`, indexes 0 to
 * `count - 1` in order) instead of travelling in `contents`. The server holds it for the
 * connection that read it until the last part is taken, `release` is sent, or it idles.
 */
export const ProjectPreviewTextParts = Schema.Struct({
  handle: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  count: Schema.Number,
  /** UTF-16 code units in the whole text. */
  chars: Schema.Number,
});
export type ProjectPreviewTextParts = typeof ProjectPreviewTextParts.Type;

export const ProjectReadFilePreviewPartInput = Schema.Struct({
  handle: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  /** The next part, or the last one again (a retry after a lost reply). */
  index: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  /** Drop the held text now (the app stopped reading); answers with empty text. */
  release: Schema.optional(Schema.Boolean),
});
export type ProjectReadFilePreviewPartInput = typeof ProjectReadFilePreviewPartInput.Type;

export const ProjectReadFilePreviewPartResult = Schema.Struct({
  text: Schema.String,
});
export type ProjectReadFilePreviewPartResult = typeof ProjectReadFilePreviewPartResult.Type;

/** A cheap check of one file's size and modification time (Direct SSH early hint). */
export const ProjectFileStatInput = Schema.Struct({
  executionTargetId: Schema.optional(ExecutionTargetId),
  cwd: FilesystemPath,
  relativePath: FilesystemPath.check(Schema.isMaxLength(4096)),
  /** `relativePath` names a non-UTF-8 entry by its listing escape. */
  nameEscaped: Schema.optional(Schema.Boolean),
});
export type ProjectFileStatInput = typeof ProjectFileStatInput.Type;

export const ProjectFileStatResult = Schema.Struct({
  /** Opaque; compared for equality only. Absent when the file is gone. */
  version: Schema.optional(Schema.String),
  sizeBytes: Schema.optional(Schema.Number),
  /** The backend can't stat files this way (an older owner): stop polling. */
  unsupported: Schema.optional(Schema.Boolean),
});
export type ProjectFileStatResult = typeof ProjectFileStatResult.Type;

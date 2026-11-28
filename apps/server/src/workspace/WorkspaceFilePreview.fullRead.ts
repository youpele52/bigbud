/**
 * Turns an E4b full read into a Files preview: the decoded text with its format, and the
 * read-only reason a file has before any transport rule (too large, binary, a decode a save
 * can't write back byte for byte, or no identifiable encoding). Other text gets the
 * transport's own capability from `textEdit` for its format (none: the caller decides later,
 * as Direct SSH does).
 *
 * Decoding is asynchronous (1 MiB steps between event-loop turns). A text whose JSON reply
 * would exceed `FULL_READ_TEXT_DELIVERY_MAX_BYTES` in UTF-8 (escapes counted) degrades to
 * `tooLarge` with its start. The read's memory budget is returned once the preview is
 * built; its charge (`FULL_READ_MEMORY_FACTOR` times the file) also covers the text and
 * JSON reply that live on while the reply is sent. A file
 * that kept changing through every attempt shows its latest start, read only
 * (`fileChanging`).
 *
 * @module WorkspaceFilePreview.fullRead
 */
import type {
  ProjectFileEditCapability,
  ProjectReadFilePreviewResult,
} from "@bigbud/contracts/workspace/project.ts";

import { readOnlyFileEdit } from "../workspace-runtime/fileEditCapability.ts";
import {
  FULL_READ_TEXT_DELIVERY_MAX_BYTES,
  readFullFile,
  type FullReadOptions,
  type FullReadOutcome,
  type FullReadPort,
} from "./WorkspaceFileFullRead.ts";
import {
  decodeWorkspaceFileAsync,
  type WorkspaceFileDecode,
  type WorkspaceTextFormat,
} from "./WorkspaceFileText.ts";

export type FullReadPreview = Omit<ProjectReadFilePreviewResult, "relativePath">;
/** The transport's capability for a whole, losslessly decoded text in `format`. */
type TextEdit = (format: WorkspaceTextFormat) => ProjectFileEditCapability | undefined;
type Text = Extract<WorkspaceFileDecode, { kind: "text" }>;

/** How much of an over-limit text the preview still shows. */
export const TOO_LARGE_HEAD_CHARS = 1024 * 1024;

const unreadable = (sizeBytes: number, edit: ProjectFileEditCapability): FullReadPreview => ({
  // No text stands for the file: never complete, so it can't be edited or reconciled.
  contents: "",
  sizeBytes,
  truncated: true,
  edit,
});

const tooLargeEdit = (limitBytes: number) => ({
  ...readOnlyFileEdit("tooLarge"),
  limitBytes,
});

/** The start of a text that isn't presented whole, read only for `edit`'s reason. */
function headText(
  decoded: Text,
  sizeBytes: number,
  edit: ProjectFileEditCapability,
): FullReadPreview {
  const { lossless: _whole, ...format } = decoded.format;
  return {
    contents: decoded.contents.slice(0, TOO_LARGE_HEAD_CHARS),
    sizeBytes,
    truncated: true,
    edit,
    textFormat: format,
  };
}

/** A first part only (too large, or changing through every attempt): its decoded start. */
async function headPreview(
  head: Uint8Array,
  sizeBytes: number,
  edit: ProjectFileEditCapability,
  signal: AbortSignal | undefined,
): Promise<FullReadPreview> {
  const decoded = await decodeSafely(head, false, signal);
  if (decoded !== "tooLong" && decoded.kind === "binary")
    return unreadable(sizeBytes, readOnlyFileEdit("binary"));
  if (decoded === "tooLong" || decoded.kind !== "text") return unreadable(sizeBytes, edit);
  return headText(decoded, sizeBytes, edit);
}

const STRING_TOO_LONG = /invalid string length|out of memory/i;

async function decodeSafely(
  bytes: Uint8Array,
  complete: boolean,
  signal: AbortSignal | undefined,
): Promise<WorkspaceFileDecode | "tooLong"> {
  try {
    return await decodeWorkspaceFileAsync(bytes, { complete, signal });
  } catch (cause) {
    // More text than a JavaScript string can hold (V8: "Invalid string length"; JSC: "Out of
    // memory"). Any other RangeError is a bug and surfaces.
    if (cause instanceof RangeError && STRING_TOO_LONG.test(cause.message)) return "tooLong";
    throw cause;
  }
}

export async function previewFromFullRead(
  outcome: FullReadOutcome,
  textEdit: TextEdit,
  signal?: AbortSignal,
): Promise<FullReadPreview> {
  if (outcome.kind === "binary") return unreadable(outcome.sizeBytes, readOnlyFileEdit("binary"));
  if (outcome.kind === "tooLarge")
    return headPreview(outcome.head, outcome.sizeBytes, tooLargeEdit(outcome.limitBytes), signal);
  if (outcome.kind === "changing")
    return headPreview(outcome.head, outcome.sizeBytes, readOnlyFileEdit("fileChanging"), signal);
  const { bytes, sha256 } = outcome;
  const decoded = await decodeSafely(bytes, true, signal);
  const limit = FULL_READ_TEXT_DELIVERY_MAX_BYTES;
  if (decoded === "tooLong") return unreadable(bytes.byteLength, tooLargeEdit(limit));
  if (decoded.kind === "binary") return unreadable(bytes.byteLength, readOnlyFileEdit("binary"));
  if (decoded.kind === "unknownEncoding")
    return unreadable(bytes.byteLength, readOnlyFileEdit("encodingUnknown"));
  // Escapes and multi-byte characters make the reply longer than the file's bytes.
  if (decoded.jsonBytes > limit) return headText(decoded, bytes.byteLength, tooLargeEdit(limit));
  // E4c: a save writes the file's own encoding back, so only a decode that re-encodes to
  // exactly these bytes may become editable; the transport decides the rest.
  const edit =
    decoded.format.lossless === false
      ? readOnlyFileEdit("encodingNotSaveable")
      : textEdit(decoded.format);
  return {
    contents: decoded.contents,
    sizeBytes: bytes.byteLength,
    truncated: false,
    sha256,
    ...(edit === undefined ? {} : { edit }),
    textFormat: decoded.format,
  };
}

/**
 * A full read and its preview. The read's memory budget is held until the preview is built
 * and charged for what outlives it (see `WorkspaceFileFullRead.budget`), so it doesn't need
 * to reach into the RPC layer to wait for the reply to be written.
 */
export async function readFullPreview(
  port: FullReadPort,
  options: FullReadOptions,
  textEdit: (outcome: FullReadOutcome) => TextEdit,
): Promise<FullReadPreview> {
  const outcome = await readFullFile(port, options);
  try {
    return await previewFromFullRead(outcome, textEdit(outcome), options.signal);
  } finally {
    if (outcome.kind === "complete") outcome.release?.();
  }
}

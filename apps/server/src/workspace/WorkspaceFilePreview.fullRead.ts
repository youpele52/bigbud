/**
 * Turns an E4b full read into a Files preview: the decoded text with its format, and the
 * read-only reason a file has before any transport rule (too large, binary, an encoding a
 * save can't write yet, or no identifiable encoding). UTF-8 text gets the transport's own
 * capability from `utf8Edit` (none: the caller decides later, as Direct SSH does).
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
import { decodeWorkspaceFileAsync, type WorkspaceFileDecode } from "./WorkspaceFileText.ts";

export type FullReadPreview = Omit<ProjectReadFilePreviewResult, "relativePath">;
type Utf8Edit = () => ProjectFileEditCapability | undefined;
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
  utf8Edit: Utf8Edit,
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
  // Saves write UTF-8 until E4c, so any other encoding stays read only.
  const edit =
    decoded.format.encoding === "utf-8" ? utf8Edit() : readOnlyFileEdit("encodingNotSaveable");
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
  utf8Edit: (outcome: FullReadOutcome) => Utf8Edit,
): Promise<FullReadPreview> {
  const outcome = await readFullFile(port, options);
  try {
    return await previewFromFullRead(outcome, utf8Edit(outcome), options.signal);
  } finally {
    if (outcome.kind === "complete") outcome.release?.();
  }
}

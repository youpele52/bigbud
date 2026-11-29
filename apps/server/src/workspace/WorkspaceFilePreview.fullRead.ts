/**
 * Turns an E4b full read into a Files preview: the decoded text with its format, and the
 * read-only reason a file has before any transport rule (too large, binary, a decode a save
 * can't write back byte for byte, or no identifiable encoding). Other text gets the
 * transport's own capability from `textEdit` for its format (none: the caller decides later,
 * as Direct SSH does).
 *
 * Decoding is asynchronous (1 MiB steps between event-loop turns). A text whose JSON reply
 * would exceed `FULL_READ_TEXT_DELIVERY_MAX_BYTES` in UTF-8 (escapes counted) degrades to
 * `tooLarge` with its start. E4d: a client that asks for `delivery: "parts"` gets a large text
 * through `WorkspaceFilePreview.parts` instead, up to `APP_TEXT_MAX_CHARS`, and the read's
 * budget stays charged until the app has taken it; "Reopen with encoding…" decodes strictly
 * as the chosen label. The read's memory budget is otherwise returned once the preview is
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
import {
  PROJECT_PREVIEW_TEXT_LIMIT_BYTES,
  PROJECT_PREVIEW_TEXT_MAX_CHARS,
} from "@bigbud/contracts/workspace/projectReadPreview.ts";

import { readOnlyFileEdit } from "../workspace-runtime/fileEditCapability.ts";
import {
  FULL_READ_TEXT_DELIVERY_MAX_BYTES,
  readFullFile,
  type FullReadOptions,
  type FullReadOutcome,
  type FullReadPort,
} from "./WorkspaceFileFullRead.ts";
import { holdPreviewText } from "./WorkspaceFilePreview.parts.ts";
import {
  decodeWorkspaceFileAsync,
  type DecodeOptions,
  type WorkspaceFileDecode,
  type WorkspaceTextFormat,
} from "./WorkspaceFileText.ts";

export type FullReadPreview = Omit<ProjectReadFilePreviewResult, "relativePath">;
/** The transport's capability for a whole, losslessly decoded text in `format`. */
type TextEdit = (format: WorkspaceTextFormat) => ProjectFileEditCapability | undefined;
type Text = Extract<WorkspaceFileDecode, { kind: "text" }>;

/** How much of an over-limit text the preview still shows. */
export const TOO_LARGE_HEAD_CHARS = 1024 * 1024;
/**
 * E4d: with `delivery: "parts"`, a text whose JSON reply would take more than this goes in
 * parts (`WorkspaceFilePreview.parts`); smaller texts still travel in `contents`.
 */
export const PREVIEW_PARTS_MIN_JSON_BYTES = 8 * 1024 * 1024;
/** The longest text the app can hold as one string; a longer one opens `tooLarge` (256 MiB). */
export const APP_TEXT_MAX_CHARS = PROJECT_PREVIEW_TEXT_MAX_CHARS;
const APP_TEXT_LIMIT_BYTES = PROJECT_PREVIEW_TEXT_LIMIT_BYTES;

/** E4d request options a preview is built with. */
export interface PreviewOptions {
  /** The app takes a large text in parts (`delivery: "parts"`). */
  readonly parts?: boolean | undefined;
  /** "Reopen with encoding…": decode strictly as this label. */
  readonly encoding?: string | undefined;
  /** Takes over the read's memory budget when the text is held for parts. */
  readonly takeRelease?: () => (() => void) | undefined;
}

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

/** The first `chars` characters of a decode, whether joined or kept in pieces. */
function startOf(decoded: Text, chars: number): string {
  if (!decoded.pieces) return decoded.contents.slice(0, chars);
  let text = "";
  for (const piece of decoded.pieces) {
    if (text.length >= chars) break;
    text += piece;
  }
  return text.slice(0, chars);
}

/** The start of a text that isn't presented whole, read only for `edit`'s reason. */
function headText(
  decoded: Text,
  sizeBytes: number,
  edit: ProjectFileEditCapability,
): FullReadPreview {
  const { lossless: _whole, ...format } = decoded.format;
  return {
    contents: startOf(decoded, TOO_LARGE_HEAD_CHARS),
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
  encoding: string | undefined,
): Promise<FullReadPreview> {
  const decoded = await decodeSafely(head, { complete: false, encoding }, signal);
  if (decoded !== "tooLong" && decoded.kind === "binary")
    return unreadable(sizeBytes, readOnlyFileEdit("binary"));
  if (decoded !== "tooLong" && decoded.kind === "invalidEncoding")
    return unreadable(sizeBytes, readOnlyFileEdit("encodingInvalid"));
  if (decoded === "tooLong" || decoded.kind !== "text") return unreadable(sizeBytes, edit);
  return headText(decoded, sizeBytes, edit);
}

const STRING_TOO_LONG = /invalid string length|out of memory/i;

async function decodeSafely(
  bytes: Uint8Array,
  options: DecodeOptions,
  signal: AbortSignal | undefined,
): Promise<WorkspaceFileDecode | "tooLong"> {
  try {
    return await decodeWorkspaceFileAsync(bytes, { ...options, signal });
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
  options: PreviewOptions = {},
): Promise<FullReadPreview> {
  const { encoding } = options;
  if (outcome.kind === "binary") return unreadable(outcome.sizeBytes, readOnlyFileEdit("binary"));
  if (outcome.kind === "tooLarge") {
    const edit = tooLargeEdit(outcome.limitBytes);
    return headPreview(outcome.head, outcome.sizeBytes, edit, signal, encoding);
  }
  if (outcome.kind === "changing") {
    const edit = readOnlyFileEdit("fileChanging");
    return headPreview(outcome.head, outcome.sizeBytes, edit, signal, encoding);
  }
  const { bytes, sha256 } = outcome;
  // E4d: in parts there is no reply-size limit, only what one app string can hold.
  const parts = options.parts === true;
  const decoded = await decodeSafely(
    bytes,
    { complete: true, encoding, keepPieces: parts },
    signal,
  );
  const limit = parts ? APP_TEXT_LIMIT_BYTES : FULL_READ_TEXT_DELIVERY_MAX_BYTES;
  if (decoded === "tooLong") return unreadable(bytes.byteLength, tooLargeEdit(limit));
  if (decoded.kind === "binary") return unreadable(bytes.byteLength, readOnlyFileEdit("binary"));
  if (decoded.kind === "unknownEncoding")
    return unreadable(bytes.byteLength, readOnlyFileEdit("encodingUnknown"));
  if (decoded.kind === "invalidEncoding")
    return unreadable(bytes.byteLength, readOnlyFileEdit("encodingInvalid"));
  // Escapes and multi-byte characters make the reply longer than the file's bytes.
  const over = parts ? decoded.length > APP_TEXT_MAX_CHARS : decoded.jsonBytes > limit;
  if (over) return headText(decoded, bytes.byteLength, tooLargeEdit(limit));
  // E4c: a save writes the file's own encoding back, so only a decode that re-encodes to
  // exactly these bytes may become editable; the transport decides the rest.
  const edit =
    decoded.format.lossless === false
      ? readOnlyFileEdit("encodingNotSaveable")
      : textEdit(decoded.format);
  return {
    ...textDelivery(decoded, options),
    sizeBytes: bytes.byteLength,
    truncated: false,
    sha256,
    ...(edit === undefined ? {} : { edit }),
    textFormat: decoded.format,
  };
}

/** `contents`, or (in parts, for a large text) the handle the app reads it through. */
function textDelivery(
  decoded: Text,
  options: PreviewOptions,
): Pick<FullReadPreview, "contents" | "textParts"> {
  if (!decoded.pieces) return { contents: decoded.contents };
  if (decoded.jsonBytes <= PREVIEW_PARTS_MIN_JSON_BYTES)
    return { contents: decoded.pieces.join("") };
  const release = options.takeRelease?.();
  return { contents: "", textParts: holdPreviewText(decoded.pieces, release) };
}

/**
 * A full read and its preview. The read's memory budget is held until the preview is built
 * and charged for what outlives it (see `WorkspaceFileFullRead.budget`), so it doesn't need
 * to reach into the RPC layer to wait for the reply to be written.
 */
export async function readFullPreview(
  port: FullReadPort,
  options: FullReadOptions & PreviewOptions,
  textEdit: (outcome: FullReadOutcome) => TextEdit,
): Promise<FullReadPreview> {
  const outcome = await readFullFile(port, {
    ...options,
    // E4d: in parts a file up to the transport's cap is read whole.
    ...(options.parts ? { deliveryMaxBytes: options.maxBytes } : {}),
  });
  let transferred = false;
  const takeRelease = () => {
    transferred = true;
    return outcome.kind === "complete" ? outcome.release : undefined;
  };
  try {
    return await previewFromFullRead(outcome, textEdit(outcome), options.signal, {
      ...options,
      takeRelease,
    });
  } finally {
    if (outcome.kind === "complete" && !transferred) outcome.release?.();
  }
}

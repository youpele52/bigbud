/**
 * E4b decoding of remote files for the Files preview: sniff the first 1 KiB, then confirm
 * by decoding the whole file (or a too-large file's head) strictly, 1 MiB at a time. The
 * async form yields to the event loop between pieces, so a 128 MiB decode never holds the
 * server for long. Decode only: saving still writes UTF-8, so a file in any other encoding
 * is presented read only until E4c, and a legacy encoding reports whether its bytes
 * round-trip exactly (`lossless`).
 *
 * @module WorkspaceFileText
 */
import type { ProjectFileReopenEncoding } from "@bigbud/contracts/workspace/projectReadPreview.ts";

import { LegacyRoundTrip } from "./WorkspaceFileText.encode.ts";
import {
  detectLegacyEncoding,
  hasC1Control,
  strictTextDecoder,
  type LegacyEncoding,
  type StreamDecoder,
} from "./WorkspaceFileText.legacy.ts";
import {
  matchingBomBytes,
  sniffWorkspaceFile,
  type UnicodeEncoding,
} from "./WorkspaceFileText.sniff.ts";
import { TextStatsBuilder, type WorkspaceLineEnding } from "./WorkspaceFileText.stats.ts";

export { detectLineEnding, type WorkspaceLineEnding } from "./WorkspaceFileText.stats.ts";

/** Detected encodings, plus any label chosen with "Reopen with encoding…" (E4d). */
export type WorkspaceTextEncoding = UnicodeEncoding | LegacyEncoding | ProjectFileReopenEncoding;

export interface WorkspaceTextFormat {
  /** WHATWG encoding label. */
  readonly encoding: WorkspaceTextEncoding;
  readonly bom: boolean;
  readonly lineEnding: WorkspaceLineEnding;
  /** Complete decodes only: re-encoding the text gives back exactly the file's bytes. */
  readonly lossless?: boolean;
}

export type WorkspaceFileDecode =
  | {
      readonly kind: "text";
      /** The whole text; empty when the decode kept `pieces` instead (E4d parts delivery). */
      readonly contents: string;
      /** With `keepPieces`: the text in decode order, never joined (no string-length limit). */
      readonly pieces?: readonly string[];
      /** UTF-16 code units of the text. */
      readonly length: number;
      readonly format: WorkspaceTextFormat;
      /** UTF-8 bytes of `JSON.stringify(contents)`, for the delivery limit. */
      readonly jsonBytes: number;
    }
  | { readonly kind: "binary" }
  | { readonly kind: "unknownEncoding" }
  /** E4d: the bytes aren't valid in the encoding the user chose. */
  | { readonly kind: "invalidEncoding" };

export interface DecodeOptions {
  readonly complete: boolean;
  /** E4d "Reopen with encoding…": decode strictly as this label instead of detecting. */
  readonly encoding?: string | undefined;
  /** E4d: return the decoded pieces instead of joining them into `contents`. */
  readonly keepPieces?: boolean | undefined;
}

const SAVEABLE_LEGACY: ReadonlySet<string> = new Set<LegacyEncoding>([
  "shift_jis",
  "euc-jp",
  "windows-1252",
]);

/** Bytes decoded between yields. */
export const DECODE_STEP_BYTES = 1024 * 1024;

type Step = Generator<void, WorkspaceFileDecode | undefined>;
type Label = "utf-8" | "utf-16le" | "utf-16be" | LegacyEncoding | ProjectFileReopenEncoding;

/** Strict streaming decode; `undefined` when the bytes aren't valid in `label`. */
function* decodePieces(
  label: Label | "utf-32le" | "utf-32be",
  bytes: Uint8Array,
  complete: boolean,
  feed: (piece: string) => void,
): Generator<void, boolean> {
  if (label === "utf-32le" || label === "utf-32be")
    return yield* decodeUtf32(bytes, label === "utf-32le", complete, feed);
  let decoder: StreamDecoder;
  try {
    // UTF-8 keeps a leading BOM in the text so an edited file saves back with the same
    // bytes (E1); a UTF-16 BOM is dropped from the read-only text.
    decoder = strictTextDecoder(label, label === "utf-8");
  } catch {
    return false;
  }
  for (let offset = 0; offset < bytes.length || offset === 0; offset += DECODE_STEP_BYTES) {
    const end = Math.min(bytes.length, offset + DECODE_STEP_BYTES);
    try {
      feed(
        decoder.decode(bytes.subarray(offset, end), { stream: end < bytes.length || !complete }),
      );
    } catch {
      return false;
    }
    if (end >= bytes.length) break;
    yield;
  }
  return true;
}

/** UTF-32 (no runtime decoder has it): whole code points, never a surrogate or past U+10FFFF. */
function* decodeUtf32(
  bytes: Uint8Array,
  littleEndian: boolean,
  complete: boolean,
  feed: (piece: string) => void,
): Generator<void, boolean> {
  const usable = bytes.length - (bytes.length % 4);
  if (complete && usable !== bytes.length) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, usable);
  for (let start = 0; start < usable; start += DECODE_STEP_BYTES) {
    const codes: number[] = [];
    const pieces: string[] = [];
    for (let offset = start; offset < Math.min(usable, start + DECODE_STEP_BYTES); offset += 4) {
      const code = view.getUint32(offset, littleEndian);
      if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return false;
      codes.push(code);
      if (codes.length === 8_192) pieces.push(String.fromCodePoint(...codes.splice(0)));
    }
    pieces.push(String.fromCodePoint(...codes));
    feed(pieces.join(""));
    yield;
  }
  return true;
}

function* decodeAs(
  label: Label | "utf-32le" | "utf-32be",
  bytes: Uint8Array,
  complete: boolean,
  bom: boolean,
  keepPieces = false,
): Step {
  const pieces: string[] = [];
  const stats = new TextStatsBuilder();
  const unicode = label.startsWith("utf-");
  // Only the encodings a save can write back are checked; any other (a label chosen with
  // "Reopen with encoding…") is never lossless, so it stays read only.
  const roundTrip =
    complete && SAVEABLE_LEGACY.has(label)
      ? new LegacyRoundTrip(label as LegacyEncoding, bytes)
      : undefined;
  const ok = yield* decodePieces(label, bytes, complete, (piece) => {
    pieces.push(piece);
    stats.feed(piece);
    roundTrip?.feed(piece);
  });
  if (!ok) return undefined;
  const result = stats.finish();
  // A decoded U+0000 anywhere (past the sniffed 1 KiB too) is binary, like the owner's
  // preview; so is UTF-16 that decodes to more than a tenth control characters.
  if (result.hasNul) return { kind: "binary" };
  if (label.startsWith("utf-16") && result.controls > result.length / 10) return { kind: "binary" };
  if (label === "windows-1252" && pieces.some(hasC1Control)) return undefined;
  return {
    kind: "text",
    contents: keepPieces ? "" : pieces.join(""),
    ...(keepPieces ? { pieces } : {}),
    length: result.length,
    jsonBytes: result.jsonBytes,
    format: {
      encoding: label,
      bom,
      lineEnding: result.lineEnding,
      ...(complete ? { lossless: roundTrip ? roundTrip.finish() : unicode } : {}),
    },
  };
}

function* decodeSteps(
  bytes: Uint8Array,
  { complete, encoding, keepPieces = false }: DecodeOptions,
): Generator<void, WorkspaceFileDecode> {
  if (encoding !== undefined) return yield* decodeForced(bytes, encoding, complete, keepPieces);
  const sniff = sniffWorkspaceFile(bytes);
  switch (sniff.kind) {
    case "binary":
      return { kind: "binary" };
    case "bom": {
      const body = sniff.encoding.startsWith("utf-32") ? bytes.subarray(sniff.bomBytes) : bytes;
      return (
        (yield* decodeAs(sniff.encoding, body, complete, true, keepPieces)) ?? {
          kind: "unknownEncoding",
        }
      );
    }
    case "utf16":
      // Parity said UTF-16; NULs that don't decode as UTF-16 are a binary file.
      return (
        (yield* decodeAs(sniff.encoding, bytes, complete, false, keepPieces)) ?? { kind: "binary" }
      );
    case "text": {
      const utf8 = yield* decodeAs("utf-8", bytes, complete, false, keepPieces);
      if (utf8) return utf8;
      const legacy = detectLegacyEncoding(bytes);
      return (
        (legacy && (yield* decodeAs(legacy, bytes, complete, false, keepPieces))) || {
          kind: "unknownEncoding",
        }
      );
    }
  }
}

/**
 * E4d "Reopen with encoding…": the whole file strictly in `label`, no detection. A BOM that
 * matches the label is recognised like a detected one (UTF-8 keeps it in the text).
 */
function* decodeForced(
  bytes: Uint8Array,
  label: string,
  complete: boolean,
  keepPieces: boolean,
): Generator<void, WorkspaceFileDecode> {
  const bomBytes = matchingBomBytes(bytes, label);
  const body = label.startsWith("utf-32") ? bytes.subarray(bomBytes) : bytes;
  const decoded = yield* decodeAs(
    label as ProjectFileReopenEncoding,
    body,
    complete,
    bomBytes > 0,
    keepPieces,
  );
  return decoded ?? { kind: "invalidEncoding" };
}

function settle(step: Generator<void, WorkspaceFileDecode>): WorkspaceFileDecode {
  for (;;) {
    const next = step.next();
    if (next.done) return next.value;
  }
}

/**
 * Decodes a file for preview. `complete` is false for the head of a file too large to read
 * whole: a character cut at its end is dropped instead of failing the decode.
 */
export function decodeWorkspaceFile(
  bytes: Uint8Array,
  options: DecodeOptions,
): WorkspaceFileDecode {
  return settle(decodeSteps(bytes, options));
}

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/** `decodeWorkspaceFile`, yielding to the event loop after every 1 MiB. */
export async function decodeWorkspaceFileAsync(
  bytes: Uint8Array,
  options: DecodeOptions & { readonly signal?: AbortSignal | undefined },
): Promise<WorkspaceFileDecode> {
  const step = decodeSteps(bytes, options);
  for (;;) {
    const next = step.next();
    if (next.done) return next.value;
    await yieldToEventLoop();
    options.signal?.throwIfAborted();
  }
}

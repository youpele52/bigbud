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
import { LegacyRoundTrip } from "./WorkspaceFileText.encode.ts";
import {
  detectLegacyEncoding,
  hasC1Control,
  strictTextDecoder,
  type LegacyEncoding,
  type StreamDecoder,
} from "./WorkspaceFileText.legacy.ts";
import { sniffWorkspaceFile, type UnicodeEncoding } from "./WorkspaceFileText.sniff.ts";
import { TextStatsBuilder, type WorkspaceLineEnding } from "./WorkspaceFileText.stats.ts";

export { detectLineEnding, type WorkspaceLineEnding } from "./WorkspaceFileText.stats.ts";

export type WorkspaceTextEncoding = UnicodeEncoding | LegacyEncoding;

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
      readonly contents: string;
      readonly format: WorkspaceTextFormat;
      /** UTF-8 bytes of `JSON.stringify(contents)`, for the delivery limit. */
      readonly jsonBytes: number;
    }
  | { readonly kind: "binary" }
  | { readonly kind: "unknownEncoding" };

/** Bytes decoded between yields. */
export const DECODE_STEP_BYTES = 1024 * 1024;

type Step = Generator<void, WorkspaceFileDecode | undefined>;
type Label = "utf-8" | "utf-16le" | "utf-16be" | LegacyEncoding;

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
): Step {
  const pieces: string[] = [];
  const stats = new TextStatsBuilder();
  const roundTrip =
    complete && label !== "utf-8" && !label.startsWith("utf-")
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
  const contents = pieces.join("");
  if (label === "windows-1252" && hasC1Control(contents)) return undefined;
  return {
    kind: "text",
    contents,
    jsonBytes: result.jsonBytes,
    format: {
      encoding: label,
      bom,
      lineEnding: result.lineEnding,
      ...(complete ? { lossless: roundTrip ? roundTrip.finish() : true } : {}),
    },
  };
}

function* decodeSteps(bytes: Uint8Array, complete: boolean): Generator<void, WorkspaceFileDecode> {
  const sniff = sniffWorkspaceFile(bytes);
  switch (sniff.kind) {
    case "binary":
      return { kind: "binary" };
    case "bom": {
      const body = sniff.encoding.startsWith("utf-32") ? bytes.subarray(sniff.bomBytes) : bytes;
      return (yield* decodeAs(sniff.encoding, body, complete, true)) ?? { kind: "unknownEncoding" };
    }
    case "utf16":
      // Parity said UTF-16; NULs that don't decode as UTF-16 are a binary file.
      return (yield* decodeAs(sniff.encoding, bytes, complete, false)) ?? { kind: "binary" };
    case "text": {
      const utf8 = yield* decodeAs("utf-8", bytes, complete, false);
      if (utf8) return utf8;
      const legacy = detectLegacyEncoding(bytes);
      return (
        (legacy && (yield* decodeAs(legacy, bytes, complete, false))) || { kind: "unknownEncoding" }
      );
    }
  }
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
  options: { readonly complete: boolean },
): WorkspaceFileDecode {
  return settle(decodeSteps(bytes, options.complete));
}

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/** `decodeWorkspaceFile`, yielding to the event loop after every 1 MiB. */
export async function decodeWorkspaceFileAsync(
  bytes: Uint8Array,
  options: { readonly complete: boolean; readonly signal?: AbortSignal | undefined },
): Promise<WorkspaceFileDecode> {
  const step = decodeSteps(bytes, options.complete);
  for (;;) {
    const next = step.next();
    if (next.done) return next.value;
    await yieldToEventLoop();
    options.signal?.throwIfAborted();
  }
}

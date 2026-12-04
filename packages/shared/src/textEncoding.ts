/**
 * E4c: encoding edited text back into a file's own encoding (remote file editing plan,
 * decision 3). The Files preview decodes UTF-8 (a BOM stays in the text), UTF-16 and UTF-32
 * (a BOM is dropped from the text), and the legacy encodings in `textEncoding.legacy`. A save
 * writes the same encoding and BOM back; a character the encoding can't represent stops the
 * save with its position, so the app can offer "Save as UTF-8" instead of losing it.
 *
 * @module textEncoding
 */
import { legacyEncodeTable, type LegacyEncoding } from "./textEncoding.legacy.ts";

export interface TextEncodingFormat {
  /** WHATWG label, as the preview reports it. */
  readonly encoding: string;
  readonly bom: boolean;
  readonly lineEnding?: "lf" | "crlf" | "cr" | "mixed" | "none";
}

export type TextEncodeResult =
  | { readonly kind: "bytes"; readonly bytes: Uint8Array }
  /** `index` is the UTF-16 offset of the first character the encoding has no bytes for. */
  | { readonly kind: "unrepresentable"; readonly index: number; readonly character: string }
  /**
   * A lone surrogate at `index`: not text any encoding can write, UTF-8 included, so "Save as
   * UTF-8" can't help (review finding 10).
   */
  | { readonly kind: "invalid"; readonly index: number }
  | { readonly kind: "unsupported" };

const LEGACY: ReadonlySet<string> = new Set<LegacyEncoding>([
  "shift_jis",
  "euc-jp",
  "windows-1252",
]);
const utf8 = new TextEncoder();

/** Whether a save can write `encoding` back. */
export function canEncodeText(encoding: string): boolean {
  return (
    encoding === "utf-8" ||
    encoding === "utf-16le" ||
    encoding === "utf-16be" ||
    encoding === "utf-32le" ||
    encoding === "utf-32be" ||
    LEGACY.has(encoding)
  );
}

/** The first unpaired surrogate, which no Unicode encoding can write. */
function unpairedSurrogate(text: string): number {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        index += 1;
        continue;
      }
      return index;
    }
    if (code >= 0xdc00 && code <= 0xdfff) return index;
  }
  return -1;
}

function unrepresentable(text: string, index: number): TextEncodeResult {
  const code = text.codePointAt(index) ?? 0;
  return { kind: "unrepresentable", index, character: String.fromCodePoint(code) };
}

function utf16(text: string, bom: boolean, littleEndian: boolean): Uint8Array {
  const offset = bom ? 2 : 0;
  const bytes = new Uint8Array(offset + text.length * 2);
  const view = new DataView(bytes.buffer);
  if (bom) view.setUint16(0, 0xfeff, littleEndian);
  for (let index = 0; index < text.length; index += 1)
    view.setUint16(offset + index * 2, text.charCodeAt(index), littleEndian);
  return bytes;
}

function utf32(text: string, bom: boolean, littleEndian: boolean): Uint8Array {
  const codes: number[] = bom ? [0xfeff] : [];
  for (const character of text) codes.push(character.codePointAt(0) ?? 0);
  const bytes = new Uint8Array(codes.length * 4);
  const view = new DataView(bytes.buffer);
  codes.forEach((code, index) => view.setUint32(index * 4, code, littleEndian));
  return bytes;
}

function legacy(text: string, label: LegacyEncoding): TextEncodeResult {
  const table = legacyEncodeTable(label);
  if (!table) return { kind: "unsupported" };
  const out = new Uint8Array(text.length * 2);
  let length = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) {
      out[length++] = code;
      continue;
    }
    const encoded = table.get(code);
    if (!encoded) return unrepresentable(text, index);
    for (const byte of encoded) out[length++] = byte;
  }
  return { kind: "bytes", bytes: out.subarray(0, length) };
}

/**
 * The bytes `text` takes in `format`'s encoding, BOM included (UTF-8 keeps its BOM in the
 * text, as the preview decodes it; UTF-16 and UTF-32 get theirs back here).
 */
export function encodeText(text: string, format: TextEncodingFormat): TextEncodeResult {
  const { encoding, bom } = format;
  if (!canEncodeText(encoding)) return { kind: "unsupported" };
  const surrogate = unpairedSurrogate(text);
  if (surrogate >= 0) return { kind: "invalid", index: surrogate };
  switch (encoding) {
    case "utf-8":
      return { kind: "bytes", bytes: utf8.encode(text) };
    case "utf-16le":
    case "utf-16be":
      return { kind: "bytes", bytes: utf16(text, bom, encoding === "utf-16le") };
    case "utf-32le":
    case "utf-32be":
      return { kind: "bytes", bytes: utf32(text, bom, encoding === "utf-32le") };
    default:
      return LEGACY.has(encoding)
        ? legacy(text, encoding as LegacyEncoding)
        : { kind: "unsupported" };
  }
}

/**
 * Line breaks typed into a file whose lines all end the same way take that ending: a lone LF
 * becomes CRLF in a CRLF file, or CR in a CR file. Mixed, LF-only and single-line files are
 * written as typed.
 */
export function matchLineEndings(
  text: string,
  lineEnding: TextEncodingFormat["lineEnding"],
): string {
  if (lineEnding === "crlf") return text.replace(/(?<!\r)\n/g, "\r\n");
  if (lineEnding === "cr") return text.replace(/\r?\n/g, "\r");
  return text;
}

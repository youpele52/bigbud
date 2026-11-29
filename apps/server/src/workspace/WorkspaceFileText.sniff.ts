/**
 * E4b sniffing on a file's first 1 KiB: byte order marks, well-known binary signatures,
 * NUL parity for BOM-less UTF-16, and text-likeness. Cheap and host-independent; the
 * confirming decode of the whole file happens in `WorkspaceFileText.ts`.
 *
 * @module WorkspaceFileText.sniff
 */

/** How much of the file the sniffer looks at. */
export const SNIFF_BYTES = 1024;

export type UnicodeEncoding = "utf-8" | "utf-16le" | "utf-16be" | "utf-32le" | "utf-32be";

export type Sniff =
  | { readonly kind: "binary" }
  /** A byte order mark names the encoding; `bomBytes` is its length. */
  | { readonly kind: "bom"; readonly encoding: UnicodeEncoding; readonly bomBytes: number }
  /** BOM-less UTF-16 by NUL parity: ASCII-heavy text has a NUL in every other byte. */
  | { readonly kind: "utf16"; readonly encoding: "utf-16le" | "utf-16be" }
  /** No NULs and text-like: UTF-8 first, then the legacy candidates. */
  | { readonly kind: "text" };

const startsWith = (bytes: Uint8Array, prefix: ReadonlyArray<number>, at = 0) =>
  bytes.length >= at + prefix.length && prefix.every((byte, index) => bytes[at + index] === byte);
const ascii = (text: string) => Array.from(text, (char) => char.charCodeAt(0));

// Signatures whose bytes no text file starts with (control bytes, or an exact ASCII header
// that no editable text uses, such as `%PDF-`).
const SIGNATURES: ReadonlyArray<ReadonlyArray<number>> = [
  [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], // PNG
  [0xff, 0xd8, 0xff], // JPEG
  ascii("GIF87a"),
  ascii("GIF89a"),
  ascii("%PDF-"),
  [0x50, 0x4b, 0x03, 0x04], // ZIP (also docx, jar, apk)
  [0x50, 0x4b, 0x05, 0x06],
  [0x50, 0x4b, 0x07, 0x08],
  [0x1f, 0x8b], // gzip
  [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00], // xz
  [0x28, 0xb5, 0x2f, 0xfd], // zstd
  [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c], // 7z
  [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07], // RAR
  [0x7f, 0x45, 0x4c, 0x46], // ELF
  [0xfe, 0xed, 0xfa, 0xce], // Mach-O
  [0xfe, 0xed, 0xfa, 0xcf],
  [0xce, 0xfa, 0xed, 0xfe],
  [0xcf, 0xfa, 0xed, 0xfe],
  [0xca, 0xfe, 0xba, 0xbe], // Mach-O universal, Java class
  [0x00, 0x61, 0x73, 0x6d], // WebAssembly
  ascii("SQLite format 3\0"),
  [0x4f, 0x67, 0x67, 0x53, 0x00], // Ogg
  ascii("fLaC"),
  [0x49, 0x49, 0x2a, 0x00], // TIFF
  [0x4d, 0x4d, 0x00, 0x2a],
  ascii("wOFF"),
  ascii("wOF2"),
  [0x00, 0x01, 0x00, 0x00, 0x00], // TrueType
  ascii("BZh"), // bzip2 (checked with its block magic below)
];

function hasSignature(bytes: Uint8Array): boolean {
  for (const signature of SIGNATURES) {
    if (!startsWith(bytes, signature)) continue;
    // `BZh` alone could start a text file; bzip2 follows with a level and the block magic.
    if (signature.length === 3 && signature[0] === 0x42) {
      return startsWith(bytes, [0x31, 0x41, 0x59, 0x26, 0x53, 0x59], 4);
    }
    return true;
  }
  // RIFF containers (WebP, WAV, AVI), ISO media (`ftyp` at 4: MP4, MOV, HEIC), tar.
  if (
    startsWith(bytes, ascii("RIFF")) &&
    ["WEBP", "WAVE", "AVI "].some((form) => startsWith(bytes, ascii(form), 8))
  )
    return true;
  if (startsWith(bytes, ascii("ftyp"), 4)) return true;
  return startsWith(bytes, ascii("ustar"), 257);
}

/** Byte order marks, longest first (UTF-32LE starts with the UTF-16LE mark). */
/** E4d: the length of a BOM at the start of `bytes` that names `label` itself, else 0. */
export function matchingBomBytes(bytes: Uint8Array, label: string): number {
  const marked = bom(bytes);
  return marked?.kind === "bom" && marked.encoding === label ? marked.bomBytes : 0;
}

function bom(bytes: Uint8Array): Sniff | undefined {
  if (startsWith(bytes, [0xef, 0xbb, 0xbf])) return { kind: "bom", encoding: "utf-8", bomBytes: 3 };
  if (startsWith(bytes, [0xff, 0xfe, 0x00, 0x00]))
    return { kind: "bom", encoding: "utf-32le", bomBytes: 4 };
  if (startsWith(bytes, [0x00, 0x00, 0xfe, 0xff]))
    return { kind: "bom", encoding: "utf-32be", bomBytes: 4 };
  if (startsWith(bytes, [0xff, 0xfe])) return { kind: "bom", encoding: "utf-16le", bomBytes: 2 };
  if (startsWith(bytes, [0xfe, 0xff])) return { kind: "bom", encoding: "utf-16be", bomBytes: 2 };
  return undefined;
}

/**
 * NUL parity: in BOM-less UTF-16 of mostly ASCII text, one byte of nearly every pair is NUL
 * (the high byte), and the other almost never is.
 */
function utf16ByParity(sample: Uint8Array): Sniff | undefined {
  const pairs = Math.floor(sample.length / 2);
  if (pairs < 2) return undefined;
  let even = 0;
  let odd = 0;
  for (let index = 0; index < pairs * 2; index += 2) {
    if (sample[index] === 0) even += 1;
    if (sample[index + 1] === 0) odd += 1;
  }
  if (odd >= pairs * 0.3 && even <= pairs * 0.05) return { kind: "utf16", encoding: "utf-16le" };
  if (even >= pairs * 0.3 && odd <= pairs * 0.05) return { kind: "utf16", encoding: "utf-16be" };
  return undefined;
}

/** Control bytes text files do contain: backspace, tab, LF, VT, FF, CR and ESC (ANSI logs). */
const TEXT_CONTROLS = new Set([0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x1b]);
const isBinaryControl = (byte: number) =>
  (byte < 0x20 && !TEXT_CONTROLS.has(byte)) || byte === 0x7f;

/** Classifies a file from its first `SNIFF_BYTES`. */
export function sniffWorkspaceFile(head: Uint8Array): Sniff {
  const sample = head.subarray(0, SNIFF_BYTES);
  const marked = bom(sample);
  if (marked) return marked;
  if (hasSignature(sample)) return { kind: "binary" };
  const utf16 = utf16ByParity(sample);
  if (utf16) return utf16;
  let controls = 0;
  for (const byte of sample) {
    if (byte === 0) return { kind: "binary" };
    if (isBinaryControl(byte)) controls += 1;
  }
  // A few stray control bytes still read as text; a tenth of the sample does not.
  return controls > sample.length / 10 ? { kind: "binary" } : { kind: "text" };
}

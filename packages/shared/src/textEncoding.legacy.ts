/**
 * Encoders for the legacy encodings the Files preview decodes (Shift_JIS, EUC-JP and
 * Windows-1252), rebuilt from decoders because runtimes ship only UTF-8 encoders. For each
 * code point the first index pointer that decodes to it wins, so every character encodes to
 * bytes that decode back to it (the WHATWG encoders' lossy fallbacks are left out); Shift_JIS skips the
 * NEC-selected IBM extension pointers 8272-8835, as the standard's encoder does. Shared by the
 * server (the `lossless` round-trip check) and the app (saving in the file's own encoding).
 *
 * @module textEncoding.legacy
 */

export type LegacyEncoding = "shift_jis" | "euc-jp" | "windows-1252";

/** Code point → the bytes the standard's encoder writes for it (ASCII is not listed). */
export type LegacyEncodeTable = ReadonlyMap<number, readonly number[]>;

/**
 * Windows-1252 0x80-0x9F. Node decodes the `windows-1252` label as ISO-8859-1, so this code
 * page is mapped here, the same in every runtime. The five undefined bytes stay C1 controls,
 * as in the WHATWG index.
 */
export const WINDOWS_1252_HIGH = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";

const tables = new Map<LegacyEncoding, LegacyEncodeTable>();

function decoder(label: string): TextDecoder | undefined {
  try {
    // Some runtime typings list only their built-in labels; every WHATWG label is accepted.
    return new TextDecoder(label as ConstructorParameters<typeof TextDecoder>[0], { fatal: true });
  } catch {
    return undefined;
  }
}

function addPair(table: Map<number, readonly number[]>, decode: TextDecoder, bytes: number[]) {
  let text: string;
  try {
    text = decode.decode(Uint8Array.from(bytes));
  } catch {
    return; // Not a character in this encoding.
  }
  if (text.length !== 1 || text === "�") return;
  const code = text.charCodeAt(0);
  if (!table.has(code)) table.set(code, bytes);
}

function windows1252(): LegacyEncodeTable {
  const table = new Map<number, readonly number[]>();
  for (let byte = 0x80; byte <= 0xff; byte += 1) {
    const code = byte < 0xa0 ? WINDOWS_1252_HIGH.charCodeAt(byte - 0x80) : byte;
    // The undefined bytes decode to C1 controls, which never pass as text.
    if (code >= 0x80 && code <= 0x9f) continue;
    if (!table.has(code)) table.set(code, [byte]);
  }
  return table;
}

function build(label: LegacyEncoding): LegacyEncodeTable | undefined {
  if (label === "windows-1252") return windows1252();
  const decode = decoder(label);
  if (!decode) return undefined;
  const table = new Map<number, readonly number[]>();
  if (label === "shift_jis") {
    for (let pointer = 0; pointer < 11_280; pointer += 1) {
      if (pointer >= 8272 && pointer <= 8835) continue;
      const lead = Math.floor(pointer / 188);
      const trail = pointer % 188;
      addPair(table, decode, [
        lead + (lead < 0x1f ? 0x81 : 0xc1),
        trail + (trail < 0x3f ? 0x40 : 0x41),
      ]);
    }
    for (let byte = 0xa1; byte <= 0xdf; byte += 1) addPair(table, decode, [byte]);
    // WHATWG decodes 0x80 as U+0080; runtimes that don't keep it unrepresentable.
    addPair(table, decode, [0x80]);
  } else {
    for (let pointer = 0; pointer < 94 * 94; pointer += 1)
      addPair(table, decode, [Math.floor(pointer / 94) + 0xa1, (pointer % 94) + 0xa1]);
    for (let byte = 0xa1; byte <= 0xdf; byte += 1) addPair(table, decode, [0x8e, byte]);
  }
  // No lossy fallbacks (U+00A5 to 0x5C, U+203E to 0x7E, U+2212 to the full-width minus): those
  // bytes decode to other characters, so a save would silently change ¥, ‾ and −. Every entry
  // here decodes back to its own character (review finding 9).
  return table;
}

/** The encoder table for `label`, built once; undefined when the runtime can't decode it. */
export function legacyEncodeTable(label: LegacyEncoding): LegacyEncodeTable | undefined {
  const cached = tables.get(label);
  if (cached) return cached;
  const built = build(label);
  if (built) tables.set(label, built);
  return built;
}

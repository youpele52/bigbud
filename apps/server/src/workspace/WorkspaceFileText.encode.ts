/**
 * Round-trip check for legacy encodings (E4b review). Runtimes ship decoders but not
 * encoders for Shift_JIS, EUC-JP and Windows-1252, so the WHATWG encoders are rebuilt from
 * the runtime's own decoder: for each code point, the first index pointer that decodes to it
 * (Shift_JIS skips the NEC-selected IBM extension pointers 8272–8835, as the standard's
 * encoder does). A file whose bytes don't come back exactly (NEC/IBM duplicates, JIS X 0212
 * in EUC-JP, which the standard never encodes) is not lossless, so a save must never
 * re-encode it (E4c).
 *
 * @module WorkspaceFileText.encode
 */
import {
  strictTextDecoder,
  type LegacyEncoding,
  type StreamDecoder,
} from "./WorkspaceFileText.legacy.ts";

type Table = Map<number, readonly number[]>;

const tables = new Map<LegacyEncoding, Table>();

function decoder(label: string): StreamDecoder | undefined {
  try {
    return strictTextDecoder(label);
  } catch {
    return undefined;
  }
}

function addPair(table: Table, decode: StreamDecoder, bytes: readonly number[]) {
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

function build(label: LegacyEncoding): Table | undefined {
  const decode = decoder(label);
  if (!decode) return undefined;
  const table: Table = new Map();
  if (label === "windows-1252") {
    for (let byte = 0x80; byte <= 0xff; byte += 1) addPair(table, decode, [byte]);
    return table;
  }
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
    for (let code = 0xff61; code <= 0xff9f; code += 1) table.set(code, [code - 0xff61 + 0xa1]);
    table.set(0x80, [0x80]);
  } else {
    for (let pointer = 0; pointer < 94 * 94; pointer += 1)
      addPair(table, decode, [Math.floor(pointer / 94) + 0xa1, (pointer % 94) + 0xa1]);
    for (let code = 0xff61; code <= 0xff9f; code += 1)
      table.set(code, [0x8e, code - 0xff61 + 0xa1]);
  }
  table.set(0xa5, [0x5c]);
  table.set(0x203e, [0x7e]);
  const minus = table.get(0xff0d);
  if (minus) table.set(0x2212, minus);
  return table;
}

function table(label: LegacyEncoding): Table | undefined {
  if (!tables.has(label)) {
    const built = build(label);
    if (!built) return undefined;
    tables.set(label, built);
  }
  return tables.get(label);
}

/**
 * Compares decoded text, piece by piece, with the original bytes re-encoded. Feed every
 * piece in order, then `finish()` is true when the encoding gave back exactly the bytes.
 */
export class LegacyRoundTrip {
  private offset = 0;
  private equal = true;
  private readonly table: Table | undefined;

  constructor(
    label: LegacyEncoding,
    private readonly bytes: Uint8Array,
  ) {
    this.table = table(label);
    if (!this.table) this.equal = false;
  }

  feed(piece: string): void {
    const { table, bytes } = this;
    if (!this.equal || !table) return;
    for (let index = 0; index < piece.length; index += 1) {
      const code = piece.charCodeAt(index);
      if (code < 0x80) {
        if (bytes[this.offset] !== code) return void (this.equal = false);
        this.offset += 1;
        continue;
      }
      const encoded = table.get(code);
      if (!encoded) return void (this.equal = false);
      for (const byte of encoded) {
        if (bytes[this.offset] !== byte) return void (this.equal = false);
        this.offset += 1;
      }
    }
  }

  finish(): boolean {
    return this.equal && this.offset === this.bytes.byteLength;
  }
}

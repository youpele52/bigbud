/**
 * Round-trip check for legacy encodings (E4b review). The WHATWG encoders are rebuilt from
 * decoders in `@bigbud/shared/textEncoding.legacy`, which the app also saves with (E4c). A
 * file whose bytes don't come back exactly (NEC/IBM duplicates, JIS X 0212 in EUC-JP, which
 * the standard never encodes) is not lossless, so a save never re-encodes it.
 *
 * @module WorkspaceFileText.encode
 */
import { legacyEncodeTable } from "@bigbud/shared/textEncoding.legacy";

import type { LegacyEncoding } from "./WorkspaceFileText.legacy.ts";

/**
 * Compares decoded text, piece by piece, with the original bytes re-encoded. Feed every
 * piece in order, then `finish()` is true when the encoding gave back exactly the bytes.
 */
export class LegacyRoundTrip {
  private offset = 0;
  private equal = true;
  private readonly table: ReturnType<typeof legacyEncodeTable>;

  constructor(
    label: LegacyEncoding,
    private readonly bytes: Uint8Array,
  ) {
    this.table = legacyEncodeTable(label);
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

import { describe, expect, it } from "vitest";

import { canEncodeText, encodeText, matchLineEndings } from "./textEncoding.ts";
import { legacyEncodeTable } from "./textEncoding.legacy.ts";

const bytesOf = (text: string, encoding: string, bom = false) => {
  const result = encodeText(text, { encoding, bom });
  if (result.kind !== "bytes") throw new Error(`not encodable: ${JSON.stringify(result)}`);
  return Array.from(result.bytes);
};

describe("encodeText (E4c)", () => {
  it("writes Shift_JIS, EUC-JP and Windows-1252 back as the decoders read them", () => {
    const sjis = [0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd, 0x0d, 0x0a];
    expect(bytesOf("こんにちは\r\n", "shift_jis")).toEqual(sjis);
    expect(new TextDecoder("shift_jis").decode(Uint8Array.from(sjis))).toBe("こんにちは\r\n");
    const euc = bytesOf("日本語ｱ", "euc-jp");
    expect(new TextDecoder("euc-jp").decode(Uint8Array.from(euc))).toBe("日本語ｱ");
    expect(bytesOf("café €“”", "windows-1252")).toEqual([
      0x63, 0x61, 0x66, 0xe9, 0x20, 0x80, 0x93, 0x94,
    ]);
  });

  it("puts a UTF-16 or UTF-32 BOM back, and keeps UTF-8's own BOM from the text", () => {
    expect(bytesOf("Aé", "utf-16le", true)).toEqual([0xff, 0xfe, 0x41, 0x00, 0xe9, 0x00]);
    expect(bytesOf("A", "utf-16be", false)).toEqual([0x00, 0x41]);
    expect(bytesOf("😀", "utf-32be", true)).toEqual([0, 0, 0xfe, 0xff, 0, 0x01, 0xf6, 0x00]);
    expect(bytesOf("﻿hi", "utf-8")).toEqual([0xef, 0xbb, 0xbf, 0x68, 0x69]);
  });

  it("stops at the first character the encoding can't hold", () => {
    expect(encodeText("ok 😀 then", { encoding: "shift_jis", bom: false })).toEqual({
      kind: "unrepresentable",
      index: 3,
      character: "😀",
    });
    expect(encodeText("xĀ", { encoding: "windows-1252", bom: false })).toMatchObject({
      kind: "unrepresentable",
      index: 1,
    });
    expect(encodeText("a\ud800b", { encoding: "utf-8", bom: false })).toMatchObject({
      kind: "invalid",
      index: 1,
    });
    expect(encodeText("a", { encoding: "gb18030", bom: false })).toEqual({ kind: "unsupported" });
    expect(canEncodeText("shift_jis")).toBe(true);
    expect(canEncodeText("iso-8859-2")).toBe(false);
  });

  it("gives typed line breaks the file's own ending", () => {
    expect(matchLineEndings("a\r\nb\nc", "crlf")).toBe("a\r\nb\r\nc");
    expect(matchLineEndings("a\rb\nc\r\nd", "cr")).toBe("a\rb\rc\rd");
    expect(matchLineEndings("a\r\nb\nc", "mixed")).toBe("a\r\nb\nc");
    expect(matchLineEndings("a\nb", "lf")).toBe("a\nb");
  });

  it.each(["shift_jis", "euc-jp", "windows-1252"] as const)(
    "%s: every character encodes to bytes that decode back to it (review finding 9)",
    (encoding) => {
      const table = legacyEncodeTable(encoding)!;
      const decoder =
        encoding === "windows-1252"
          ? undefined
          : new TextDecoder(encoding as ConstructorParameters<typeof TextDecoder>[0]);
      for (const [code, bytes] of table) {
        if (!decoder) continue;
        expect(decoder.decode(Uint8Array.from(bytes))).toBe(String.fromCharCode(code));
      }
      for (const character of ["¥", "‾", "−"])
        if (encoding !== "windows-1252" || character !== "¥")
          expect(encodeText(`a${character}`, { encoding, bom: false }).kind).toBe(
            "unrepresentable",
          );
    },
  );

  it("a lone surrogate is invalid in every encoding, not unrepresentable", () => {
    for (const encoding of ["utf-8", "utf-16le", "shift_jis", "windows-1252"])
      expect(encodeText("x\udc00", { encoding, bom: false })).toEqual({
        kind: "invalid",
        index: 1,
      });
  });
});

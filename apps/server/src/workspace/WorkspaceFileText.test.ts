import { describe, expect, it } from "vitest";

import { decodeWorkspaceFile, detectLineEnding } from "./WorkspaceFileText.ts";
import { sniffWorkspaceFile } from "./WorkspaceFileText.sniff.ts";

const bytes = (...values: number[]) => Uint8Array.from(values);
const ascii = (value: string) => new TextEncoder().encode(value);
const concat = (...parts: Uint8Array[]) => Uint8Array.from(Buffer.concat(parts));
const utf16 = (value: string, littleEndian: boolean) => {
  const out = new Uint8Array(value.length * 2);
  const view = new DataView(out.buffer);
  for (let index = 0; index < value.length; index += 1)
    view.setUint16(index * 2, value.charCodeAt(index), littleEndian);
  return out;
};
const complete = { complete: true } as const;
/** A complete decode's text result, with the JSON length the delivery limit uses. */
const text = (contents: string, format: Record<string, unknown>) => ({
  kind: "text",
  contents,
  length: contents.length,
  jsonBytes: Buffer.byteLength(JSON.stringify(contents)),
  format: { lossless: true, ...format },
});

// "こんにちは世界" in Shift_JIS and EUC-JP; "café naïve" in Windows-1252.
const SHIFT_JIS = bytes(
  0x82,
  0xb1,
  0x82,
  0xf1,
  0x82,
  0xc9,
  0x82,
  0xbf,
  0x82,
  0xcd,
  0x90,
  0xa2,
  0x8a,
  0x45,
);
const EUC_JP = bytes(
  0xa4,
  0xb3,
  0xa4,
  0xf3,
  0xa4,
  0xcb,
  0xa4,
  0xc1,
  0xa4,
  0xcf,
  0xc0,
  0xa4,
  0xb3,
  0xa6,
);
const HELLO_JA = "こんにちは世界";

describe("E4b sniffing", () => {
  it("names the encoding from a byte order mark, longest mark first", () => {
    expect(sniffWorkspaceFile(bytes(0xef, 0xbb, 0xbf, 0x61))).toEqual({
      kind: "bom",
      encoding: "utf-8",
      bomBytes: 3,
    });
    expect(sniffWorkspaceFile(bytes(0xff, 0xfe, 0x00, 0x00, 0x61, 0, 0, 0))).toMatchObject({
      encoding: "utf-32le",
    });
    expect(sniffWorkspaceFile(bytes(0x00, 0x00, 0xfe, 0xff, 0, 0, 0, 0x61))).toMatchObject({
      encoding: "utf-32be",
    });
    expect(sniffWorkspaceFile(bytes(0xff, 0xfe, 0x61, 0x00))).toMatchObject({
      encoding: "utf-16le",
    });
    expect(sniffWorkspaceFile(bytes(0xfe, 0xff, 0x00, 0x61))).toMatchObject({
      encoding: "utf-16be",
    });
  });

  it("recognises common binary signatures", () => {
    const signatures = [
      bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00),
      bytes(0xff, 0xd8, 0xff, 0xe0),
      ascii("GIF89a!!"),
      ascii("%PDF-1.7\n"),
      bytes(0x50, 0x4b, 0x03, 0x04),
      bytes(0x1f, 0x8b, 0x08),
      bytes(0x7f, 0x45, 0x4c, 0x46, 0x02),
      bytes(0xcf, 0xfa, 0xed, 0xfe),
      bytes(0x00, 0x61, 0x73, 0x6d),
      ascii("SQLite format 3\0"),
      concat(ascii("RIFF"), bytes(1, 2, 3, 4), ascii("WEBP")),
      concat(bytes(0, 0, 0, 0x18), ascii("ftypmp42")),
      concat(ascii("BZh9"), bytes(0x31, 0x41, 0x59, 0x26, 0x53, 0x59)),
    ];
    for (const signature of signatures) {
      expect(sniffWorkspaceFile(signature), Buffer.from(signature).toString("hex")).toEqual({
        kind: "binary",
      });
    }
    // An ASCII prefix that only resembles a signature is still text.
    expect(sniffWorkspaceFile(ascii("BZh is a prefix\n"))).toEqual({ kind: "text" });
  });

  it("tells BOM-less UTF-16 from binary by NUL parity", () => {
    expect(sniffWorkspaceFile(utf16("hello world\n", true))).toEqual({
      kind: "utf16",
      encoding: "utf-16le",
    });
    expect(sniffWorkspaceFile(utf16("hello world\n", false))).toEqual({
      kind: "utf16",
      encoding: "utf-16be",
    });
    expect(sniffWorkspaceFile(bytes(0x61, 0x00, 0x00, 0x62, 0x63, 0x64))).toEqual({
      kind: "binary",
    });
    expect(sniffWorkspaceFile(bytes(0x01, 0x02, 0x03, 0x04, 0x61, 0x62))).toEqual({
      kind: "binary",
    });
  });
});

describe("E4b decoding", () => {
  it("keeps a UTF-8 BOM in the editable text and reports it", () => {
    expect(
      decodeWorkspaceFile(concat(bytes(0xef, 0xbb, 0xbf), ascii("a\r\nb\r\n")), complete),
    ).toEqual(text("﻿a\r\nb\r\n", { encoding: "utf-8", bom: true, lineEnding: "crlf" }));
    expect(decodeWorkspaceFile(new Uint8Array(), complete)).toMatchObject({
      contents: "",
      format: { encoding: "utf-8", bom: false, lineEnding: "none" },
    });
  });

  it("decodes UTF-16 and UTF-32 with or without a mark", () => {
    const le = decodeWorkspaceFile(concat(bytes(0xff, 0xfe), utf16("Grüße\n", true)), complete);
    expect(le).toEqual(text("Grüße\n", { encoding: "utf-16le", bom: true, lineEnding: "lf" }));
    expect(decodeWorkspaceFile(utf16("one\r\ntwo\r\n", false), complete)).toEqual(
      text("one\r\ntwo\r\n", { encoding: "utf-16be", bom: false, lineEnding: "crlf" }),
    );
    const utf32 = concat(
      bytes(0xff, 0xfe, 0, 0),
      bytes(0x00, 0xf6, 0x01, 0x00),
      bytes(0x0a, 0, 0, 0),
    );
    expect(decodeWorkspaceFile(utf32, complete)).toMatchObject({
      contents: "😀\n",
      format: { encoding: "utf-32le", bom: true },
    });
    // An odd length or an unpaired surrogate is not UTF-16.
    expect(decodeWorkspaceFile(concat(bytes(0xff, 0xfe), bytes(0x00, 0xd8)), complete)).toEqual({
      kind: "unknownEncoding",
    });
  });

  it("confirms Shift_JIS and EUC-JP by kana, and Windows-1252 by sparse letters", () => {
    expect(decodeWorkspaceFile(concat(SHIFT_JIS, ascii("\n")), complete)).toEqual(
      text(`${HELLO_JA}\n`, { encoding: "shift_jis", bom: false, lineEnding: "lf" }),
    );
    expect(decodeWorkspaceFile(EUC_JP, complete)).toMatchObject({
      contents: HELLO_JA,
      format: { encoding: "euc-jp" },
    });
    const western = concat(ascii("caf"), bytes(0xe9), ascii(" na"), bytes(0xef), ascii("ve\r"));
    expect(decodeWorkspaceFile(western, complete)).toEqual(
      text("café naïve\r", { encoding: "windows-1252", bom: false, lineEnding: "cr" }),
    );
  });

  it("leaves ambiguous legacy text unidentified instead of guessing", () => {
    // Windows-1251 "Привет мир" and GBK "你好世界": dense high bytes, no kana.
    const cyrillic = bytes(0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x20, 0xec, 0xe8, 0xf0);
    const chinese = bytes(0xc4, 0xe3, 0xba, 0xc3, 0xca, 0xc0, 0xbd, 0xe7);
    expect(decodeWorkspaceFile(cyrillic, complete)).toEqual({ kind: "unknownEncoding" });
    expect(decodeWorkspaceFile(chinese, complete)).toEqual({ kind: "unknownEncoding" });
    // Windows-1252's undefined bytes never pass as text.
    expect(decodeWorkspaceFile(concat(ascii("a"), bytes(0x81), ascii(" b")), complete)).toEqual({
      kind: "unknownEncoding",
    });
  });

  it("treats NULs and binary signatures as binary", () => {
    expect(decodeWorkspaceFile(concat(ascii("abc"), bytes(0), ascii("def")), complete)).toEqual({
      kind: "binary",
    });
    expect(decodeWorkspaceFile(bytes(0x7f, 0x45, 0x4c, 0x46, 2, 1, 1), complete)).toEqual({
      kind: "binary",
    });
  });

  it("decodes a too-large file's head even when its last character is cut", () => {
    const head = concat(ascii("ok "), bytes(0xe2, 0x82)); // "€" cut after two bytes
    expect(decodeWorkspaceFile(head, { complete: false })).toMatchObject({
      contents: "ok ",
      format: { encoding: "utf-8" },
    });
    expect(decodeWorkspaceFile(head, complete)).toEqual({ kind: "unknownEncoding" });
  });

  it("reports line-ending styles", () => {
    expect(detectLineEnding("a\nb\n")).toBe("lf");
    expect(detectLineEnding("a\r\nb")).toBe("crlf");
    expect(detectLineEnding("a\rb\r")).toBe("cr");
    expect(detectLineEnding("a\r\nb\nc")).toBe("mixed");
    expect(detectLineEnding("a\rb\nc")).toBe("mixed");
    expect(detectLineEnding("abc")).toBe("none");
  });

  it("scans a large single-style file once, not once per line", () => {
    // Regression: searching for CR from every LF made a 50 MiB LF file take minutes.
    const lines = "a line of text\n".repeat(2_000_000);
    const started = performance.now();
    expect(detectLineEnding(lines)).toBe("lf");
    expect(detectLineEnding(lines.replaceAll("\n", "\r\n"))).toBe("crlf");
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

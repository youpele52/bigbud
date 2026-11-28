import { describe, expect, it } from "vitest";

import { decodeWorkspaceFile, decodeWorkspaceFileAsync } from "./WorkspaceFileText.ts";
import { sniffWorkspaceFile } from "./WorkspaceFileText.sniff.ts";
import { TextStatsBuilder } from "./WorkspaceFileText.stats.ts";

const bytes = (...values: number[]) => Uint8Array.from(values);
const ascii = (value: string) => new TextEncoder().encode(value);
const concat = (...parts: Uint8Array[]) => Uint8Array.from(Buffer.concat(parts));
const complete = { complete: true } as const;
/** Encodes text in a single-byte code page from its 0x80-0xFF table. */
const singleByte = (high: string) => (text: string) =>
  Uint8Array.from(
    Array.from(text, (char) => {
      const code = char.charCodeAt(0);
      if (code < 0x80) return code;
      const index = high.indexOf(char);
      if (index < 0) throw new Error(`unmapped ${char}`);
      return 0x80 + index;
    }),
  );
// 0x80-0xFF of Windows-1250 and Windows-1252 (undefined bytes as U+FFFD).
const windows1250 = singleByte(
  "€\ufffd‚\ufffd„…†‡\ufffd‰Š‹ŚŤŽŹ\ufffd‘’“”•–—\ufffd™š›śťžź ˇ˘Ł¤Ą¦§¨©Ş«¬\u00ad®Ż°±˛ł´µ¶·¸ąş»Ľ˝ľż" +
    "ŔÁÂĂÄĹĆÇČÉĘËĚÍÎĎĐŃŇÓÔŐÖ×ŘŮÚŰÜÝŢßŕáâăäĺćçčéęëěíîďđńňóôőö÷řůúűüýţ˙",
);
const windows1252 = singleByte(
  "€\ufffd‚ƒ„…†‡ˆ‰Š‹Œ\ufffdŽ\ufffd\ufffd‘’“”•–—˜™š›œ\ufffdžŸ" +
    Array.from({ length: 0x60 }, (_, index) => String.fromCharCode(0xa0 + index)).join(""),
);
const utf16le = (value: string) => Uint8Array.from(Buffer.from(value, "utf16le"));

// "こんにちは世界" in Shift_JIS and EUC-JP.
const SHIFT_JIS = bytes(0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd, 0x90, 0xa2);
const EUC_JP = bytes(0xa4, 0xb3, 0xa4, 0xf3, 0xa4, 0xcb, 0xa4, 0xc1, 0xa4, 0xcf, 0xc0, 0xa4);

describe("E4b legacy encodings: lossless round trip", () => {
  it("decodes Shift_JIS ASCII controls as themselves in every runtime (E4c second review)", () => {
    // Node's ICU table swaps 0x1A, 0x1C and 0x7F; WHATWG, Bun and browsers don't.
    const line = concat(SHIFT_JIS, ascii(" plain text on this line\n"));
    const text = concat(...Array.from({ length: 40 }, () => line), bytes(0x7f), line);
    const decoded = decodeWorkspaceFile(text, complete);
    expect(decoded).toMatchObject({ format: { encoding: "shift_jis", lossless: true } });
    const contents = decoded.kind === "text" ? decoded.contents : "";
    expect(contents).toContain("\u007f");
    expect(contents).not.toContain("\u001a");
  });

  it("marks genuine Shift_JIS, EUC-JP and Windows-1252 text lossless", () => {
    expect(decodeWorkspaceFile(concat(SHIFT_JIS, ascii("\n")), complete)).toMatchObject({
      format: { encoding: "shift_jis", lossless: true },
    });
    expect(decodeWorkspaceFile(EUC_JP, complete)).toMatchObject({
      format: { encoding: "euc-jp", lossless: true },
    });
  });

  it("marks NEC and IBM duplicate Shift_JIS codes not lossless", () => {
    // 87 9A (NEC row 13 "∵") re-encodes as 81 E6; ED 40 (NEC-selected IBM "纊") as FA 5C.
    for (const duplicate of [bytes(0x87, 0x9a), bytes(0xed, 0x40)]) {
      expect(decodeWorkspaceFile(concat(SHIFT_JIS, duplicate), complete)).toMatchObject({
        kind: "text",
        format: { encoding: "shift_jis", lossless: false },
      });
    }
  });

  it("marks EUC-JP with JIS X 0212 (never encoded by the standard) not lossless", () => {
    expect(decodeWorkspaceFile(concat(EUC_JP, bytes(0x8f, 0xb0, 0xa1)), complete)).toMatchObject({
      kind: "text",
      format: { encoding: "euc-jp", lossless: false },
    });
  });

  it("reports lossless only for complete decodes", () => {
    const head = decodeWorkspaceFile(SHIFT_JIS, { complete: false });
    expect(head).toMatchObject({ kind: "text", format: { encoding: "shift_jis" } });
    expect(head.kind === "text" && "lossless" in head.format).toBe(false);
  });
});

describe("E4b legacy encodings: detection", () => {
  it("leaves Korean EUC-KR with jamo unidentified (its jamo row reads as EUC-JP kana)", () => {
    // "안녕하세요 ㅋㅋ": Hangul syllables plus two compatibility jamo (row A4).
    const korean = bytes(
      0xbe,
      0xc8,
      0xb3,
      0xe7,
      0xc7,
      0xcf,
      0xbc,
      0xbc,
      0xbf,
      0xe4,
      0x20,
      0xa4,
      0xbb,
      0xa4,
      0xbb,
    );
    expect(decodeWorkspaceFile(korean, complete)).toEqual({ kind: "unknownEncoding" });
  });

  it("leaves Central European text unidentified rather than misreading it as Windows-1252", () => {
    // ISO-8859-2 "Příliš žluťoučký kůň" and Windows-1250 "Pięć… jesteś".
    const czech = concat(
      ascii("P"),
      bytes(0xf8, 0xed),
      ascii("li"),
      bytes(0xb9),
      ascii(" "),
      bytes(0xbe),
      ascii("lu"),
      bytes(0xbb),
      ascii("ou"),
      bytes(0xe8),
      ascii("k"),
      bytes(0xfd),
      ascii(" k"),
      bytes(0xf9, 0xf2),
      ascii("\n"),
    );
    const polish = concat(
      ascii("Pi"),
      bytes(0xea, 0xe6, 0x85),
      ascii(" jeste"),
      bytes(0x9c),
      ascii("\n"),
    );
    expect(decodeWorkspaceFile(czech, complete)).toEqual({ kind: "unknownEncoding" });
    expect(decodeWorkspaceFile(polish, complete)).toEqual({ kind: "unknownEncoding" });
  });

  it("leaves Windows-1250 Czech and Slovak unidentified (their letters read as a mix)", () => {
    // Czech "Dobrý den, děkuji za vaši zprávu. Přeji hezký večer." reads as
    // "dìkuji … Pøeji … veèer"; Slovak "Ďakujem, prajem pekný deň." as "Ïakujem … deò".
    for (const text of [
      "Dobrý den, děkuji za vaši zprávu. Přeji hezký večer.\n",
      "Přeji hezký večer.\n",
      "Ďakujem, prajem pekný deň.\n",
      "Mám rád ľudí a čaj.\n",
      "Pán Ľubomír má koňa.\n",
    ]) {
      expect(decodeWorkspaceFile(windows1250(text), complete), text).toEqual({
        kind: "unknownEncoding",
      });
    }
  });

  it("still detects genuine French, German and Spanish Windows-1252 text", () => {
    for (const [text, extra] of [
      ["Ich möchte Grüße senden. Schöne Straße.\n", []],
      ["C'est déjà l'été, où êtes-vous ? Très bien, naïve.\n", []],
      ["¿Dónde está el niño? Mañana será otro día.\n", []],
      ["Perché è così? Più tardi, città.\n", []],
      ["Det är en fin dag, på återseende.\n", []],
      ["Le prix : 5 \u20ac. ", [0x93, ...ascii("Quote"), 0x94, 0x0a]],
    ] as const) {
      const encoded = concat(windows1252(text), Uint8Array.from(extra));
      expect(decodeWorkspaceFile(encoded, complete), text).toMatchObject({
        kind: "text",
        format: { encoding: "windows-1252", lossless: true },
      });
    }
    expect(
      decodeWorkspaceFile(
        concat(windows1252("prix "), bytes(0x80), ascii(" "), bytes(0x93), ascii("q"), bytes(0x94)),
        complete,
      ),
    ).toMatchObject({ contents: "prix € “q”" });
  });
});

describe("E4b binary sniffing (review fixes)", () => {
  it("treats a U+0000 past the sniffed 1 KiB as binary, whole or head", () => {
    const late = concat(ascii("a".repeat(2_000)), bytes(0), ascii("b"));
    expect(sniffWorkspaceFile(late)).toEqual({ kind: "text" });
    expect(decodeWorkspaceFile(late, complete)).toEqual({ kind: "binary" });
    expect(decodeWorkspaceFile(late, { complete: false })).toEqual({ kind: "binary" });
  });

  it("treats RIFF as binary only for WebP, WAVE and AVI", () => {
    const riff = (form: string) =>
      concat(ascii("RIFF"), ascii("abcd"), ascii(form), ascii(" plain text"));
    for (const form of ["WEBP", "WAVE", "AVI "])
      expect(sniffWorkspaceFile(riff(form))).toEqual({ kind: "binary" });
    expect(sniffWorkspaceFile(riff("NOTE"))).toEqual({ kind: "text" });
  });

  it("treats BOM-less UTF-16 that decodes to over a tenth control characters as binary", () => {
    const noisy = utf16le("a\u0001b\u0002c\u0003d\u0004e\u0005f\u0006".repeat(10));
    expect(sniffWorkspaceFile(noisy)).toEqual({ kind: "utf16", encoding: "utf-16le" });
    expect(decodeWorkspaceFile(noisy, complete)).toEqual({ kind: "binary" });
    expect(decodeWorkspaceFile(utf16le("plain text\n".repeat(10)), complete)).toMatchObject({
      kind: "text",
      format: { encoding: "utf-16le" },
    });
  });
});

describe("E4b stepwise decoding", () => {
  it("counts line endings and JSON length across piece boundaries", () => {
    const stats = new TextStatsBuilder();
    const pieces = ["a\r", '\nb"\\\u0001', "\u007f\ud800x\r", "\r\n", "\ud83d", "\ude00"];
    for (const piece of pieces) stats.feed(piece);
    const whole = pieces.join("");
    expect(stats.finish()).toMatchObject({
      lineEnding: "mixed",
      length: whole.length,
      jsonBytes: Buffer.byteLength(JSON.stringify(whole)),
      hasNul: false,
    });
    const crlf = new TextStatsBuilder();
    for (const piece of ["one\r", "\ntwo\r", "\n"]) crlf.feed(piece);
    expect(crlf.finish().lineEnding).toBe("crlf");
  });

  it("yields to the event loop between 1 MiB steps and honours its signal", async () => {
    const big = ascii("0123456789abcdef\n".repeat(200_000)); // about 3.2 MiB
    let turns = 0;
    let running = true;
    const tick = () => {
      turns += 1;
      if (running) setImmediate(tick);
    };
    setImmediate(tick);
    const decoded = await decodeWorkspaceFileAsync(big, { complete: true });
    running = false;
    expect(decoded).toMatchObject({
      kind: "text",
      format: { encoding: "utf-8", lineEnding: "lf" },
    });
    expect(decoded.kind === "text" && decoded.contents.length).toBe(big.length);
    expect(turns).toBeGreaterThan(1);
    const controller = new AbortController();
    const pending = decodeWorkspaceFileAsync(big, { complete: true, signal: controller.signal });
    controller.abort(new Error("stop"));
    await expect(pending).rejects.toThrow("stop");
  });
});

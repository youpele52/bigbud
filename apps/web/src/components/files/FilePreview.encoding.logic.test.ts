import { describe, expect, it } from "vitest";

import { encodingNeedsAttention } from "./FilePreview.encoding.logic";

const utf8 = { encoding: "utf-8", lossless: true };

describe("encodingNeedsAttention", () => {
  it("keeps a clean, auto-detected UTF-8 file as plain status text", () => {
    expect(encodingNeedsAttention(utf8, undefined, null)).toBe(false);
    expect(encodingNeedsAttention({ encoding: "utf-8" }, undefined)).toBe(false);
  });

  it("offers the menu for legacy and UTF-16/32 encodings", () => {
    expect(encodingNeedsAttention({ encoding: "shift_jis" }, undefined)).toBe(true);
    expect(encodingNeedsAttention({ encoding: "windows-1252" }, undefined)).toBe(true);
    expect(encodingNeedsAttention({ encoding: "utf-16le" }, undefined)).toBe(true);
    expect(encodingNeedsAttention({ encoding: "utf-32be" }, undefined)).toBe(true);
  });

  it("offers the menu for a lossy decode", () => {
    expect(encodingNeedsAttention({ encoding: "utf-8", lossless: false }, undefined)).toBe(true);
  });

  it("offers the menu for unknown or invalid encodings and nothing decoded", () => {
    expect(encodingNeedsAttention(utf8, undefined, "encodingUnknown")).toBe(true);
    expect(encodingNeedsAttention(utf8, undefined, "encodingInvalid")).toBe(true);
    expect(encodingNeedsAttention(null, undefined)).toBe(true);
  });

  it("offers the menu after the user chose an encoding, even UTF-8", () => {
    expect(encodingNeedsAttention(utf8, "utf-8")).toBe(true);
  });
});

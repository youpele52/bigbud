import { describe, expect, it } from "vitest";

import { applyFilePatch, bytesToBase64, diffBytes } from "./filePatch.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("filePatch (E4c)", () => {
  it.each([
    ["hello world", "hello there world"],
    ["hello world", "hello"],
    ["abc", ""],
    ["", "new file text"],
    ["same", "same"],
    ["aaaa", "aaaaa"],
    ["line one\nline two\n", "line one\nline 2\n"],
  ])("a common prefix/suffix patch of %j to %j applies back exactly", (before, after) => {
    const base = bytes(before);
    const result = bytes(after);
    const patch = diffBytes(base, result);
    expect(patch.edits.length).toBeLessThanOrEqual(1);
    expect(applyFilePatch(base, patch)).toEqual(result);
    if (before === after) expect(patch.edits).toEqual([]);
  });

  it("a one-line edit of a large file inserts only that line", () => {
    const line = bytes("The quick brown fox jumps over the lazy dog.\n");
    const base = new Uint8Array(line.length * 100_000);
    for (let offset = 0; offset < base.length; offset += line.length) base.set(line, offset);
    const result = new Uint8Array(base.length + 1);
    result.set(base.subarray(0, 50 * line.length));
    result[50 * line.length] = 0x21;
    result.set(base.subarray(50 * line.length), 50 * line.length + 1);
    const patch = diffBytes(base, result);
    expect(patch.inserted.length).toBe(1);
    expect(Buffer.from(applyFilePatch(base, patch)).equals(Buffer.from(result))).toBe(true);
  });

  it("refuses a patch that doesn't fit its base", () => {
    const patch = diffBytes(bytes("abc"), bytes("abXc"));
    expect(() => applyFilePatch(bytes("abcd"), patch)).toThrow(RangeError);
  });

  it("encodes large byte arrays as base64 in pieces", () => {
    const data = new Uint8Array(100_000).map((_, index) => index % 256);
    expect(bytesToBase64(data)).toBe(Buffer.from(data).toString("base64"));
  });
});

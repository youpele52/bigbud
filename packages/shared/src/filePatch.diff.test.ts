import { describe, expect, it } from "vitest";

import { applyFilePatch } from "./filePatch.ts";
import { diffFileBytes } from "./filePatch.diff.ts";

const encoder = new TextEncoder();
const utf16 = (text: string) => new Uint8Array(Buffer.from(text, "utf16le"));
const numbered = (count: number) =>
  Array.from({ length: count }, (_, index) => `line ${index} of the file\n`);

function check(before: string, after: string, maxEdits?: number) {
  const base = encoder.encode(before);
  const result = encoder.encode(after);
  const patch = diffFileBytes(base, result, maxEdits);
  expect(Buffer.from(applyFilePatch(base, patch)).equals(Buffer.from(result))).toBe(true);
  return patch;
}

describe("diffFileBytes (E4c review finding 1)", () => {
  it.each([
    ["", ""],
    ["abc", "abc"],
    ["abc", ""],
    ["", "abc"],
    ["a\nb\nc\n", "a\nB\nc\n"],
    ["a\nb\nc\n", "x\na\nb\nc\ny\n"],
    ["one\ntwo\n", "two\none\n"],
    ["same\nsame\nsame\n", "same\nother\nsame\n"],
  ])("applies back exactly: %j to %j", (before, after) => {
    check(before, after);
  });

  it("edits the first and last lines of a large file as two short edits", () => {
    const lines = numbered(200_000);
    const before = lines.join("");
    const after = ["FIRST\n", ...lines.slice(1, -1), "LAST\n"].join("");
    const patch = check(before, after);
    expect(patch.edits).toHaveLength(2);
    expect(patch.inserted.length).toBeLessThan(64);
  });

  it("keeps separate edits apart and merges near ones", () => {
    const lines = numbered(1_000);
    const after = [...lines];
    after[10] = "changed ten\n";
    after[11] = "changed eleven\n";
    after[500] = "changed five hundred\n";
    const patch = check(lines.join(""), after.join(""));
    expect(patch.edits).toHaveLength(2);
  });

  it("merges the closest edits beyond the edit limit", () => {
    const lines = numbered(2_000);
    const after = lines.map((line, index) => (index % 10 === 0 ? `edited ${index}\n` : line));
    const patch = check(lines.join(""), after.join(""), 16);
    expect(patch.edits.length).toBeLessThanOrEqual(16);
    expect(patch.edits.length).toBeGreaterThan(1);
  });

  it("stays one edit when no line is unique", () => {
    const before = "x\n".repeat(1_000);
    const after = `y\n${"x\n".repeat(998)}y\n`;
    expect(check(before, after).edits).toHaveLength(1);
  });

  it("works on UTF-16 bytes", () => {
    const lines = numbered(100);
    const base = utf16(lines.join(""));
    const result = utf16(["A\n", ...lines.slice(1, -1), "B\n"].join(""));
    const patch = diffFileBytes(base, result);
    expect(Buffer.from(applyFilePatch(base, patch)).equals(Buffer.from(result))).toBe(true);
    expect(patch.edits.length).toBe(2);
  });
});

import { describe, expect, it } from "vitest";
import { isFinderPromiseName } from "./finderPromiseName";

describe("isFinderPromiseName", () => {
  it("accepts one storable path segment", () => {
    for (const name of ["note.txt", ".npm", "a b", "é".repeat(127), "a".repeat(255)]) {
      expect(isFinderPromiseName(name), name).toBe(true);
    }
  });

  it("rejects names macOS cannot store and anything that is not one segment", () => {
    for (const name of ["", ".", "..", "a/b", "a:b", "a\\b", "a\nb", "a".repeat(256)]) {
      expect(isFinderPromiseName(name), name).toBe(false);
    }
    // 128 two-byte characters are 256 bytes, though only 128 UTF-16 units.
    expect(isFinderPromiseName("é".repeat(128))).toBe(false);
    expect(isFinderPromiseName(undefined)).toBe(false);
  });
});

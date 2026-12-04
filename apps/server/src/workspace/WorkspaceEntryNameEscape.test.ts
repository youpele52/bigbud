import { describe, expect, it } from "vitest";

import {
  entryPathBytes,
  isReadableBytePath,
  unescapeEntryPath,
} from "./WorkspaceEntryNameEscape.ts";

const hex = (bytes: Uint8Array | null) => (bytes ? Buffer.from(bytes).toString("hex") : null);

describe("E4d listing escapes back to raw path bytes", () => {
  it("reverses \\xHH and \\\\ and keeps UTF-8 text as its bytes", () => {
    expect(hex(unescapeEntryPath("dir/caf\\xE9.txt"))).toBe(
      Buffer.from("dir/caf").toString("hex") + "e9" + Buffer.from(".txt").toString("hex"),
    );
    expect(hex(unescapeEntryPath("a\\\\b"))).toBe("615c62");
    expect(hex(unescapeEntryPath("é\\xff"))).toBe("c3a9ff");
  });

  it("refuses broken escapes and paths the transports refuse", () => {
    expect(unescapeEntryPath("bad\\x4")).toBeNull();
    expect(unescapeEntryPath("bad\\q")).toBeNull();
    // A backslash name stays unreachable (E4a), as do traversal and empty components.
    expect(entryPathBytes("a\\\\b")).toBeNull();
    expect(entryPathBytes("..\\xff/x")).toEqual(Uint8Array.from([0x2e, 0x2e, 0xff, 0x2f, 0x78]));
    expect(isReadableBytePath(Uint8Array.from([0x2e, 0x2e, 0x2f, 0x78]))).toBe(false);
    expect(isReadableBytePath(Uint8Array.from([0x61, 0x2f, 0x2f, 0x62]))).toBe(false);
    expect(isReadableBytePath(Uint8Array.from([0x61, 0x00]))).toBe(false);
  });
});

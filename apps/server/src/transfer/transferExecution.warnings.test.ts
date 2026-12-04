import { describe, expect, it } from "vitest";
import type { TransferEntry } from "../remote-agent/remoteAgentProtocol.transfer.ts";
import { TransferEntryWarnings } from "./transferExecution.warnings.ts";

function entry(path: string | Buffer, skip = 1): TransferEntry {
  return {
    index: 0,
    relativePath: Buffer.from(path),
    skip,
    kind: 1,
    size: 0,
    mode: 0,
    mtimeNs: 0n,
    linkTarget: new Uint8Array(),
  };
}

describe("agent transfer entry warnings", () => {
  it("keeps typed reasons, falls back to manifest skips, and does not expose raw agent errors", () => {
    const warnings = new TransferEntryWarnings();
    warnings.record(0, 1, "", entry("ok"));
    warnings.record(1, 2, "", entry("dir/socket", 2));
    warnings.record(2, 2, "", entry("dir/unreadable", 4));
    warnings.record(3, 3, "INTEGRITY_MISMATCH", entry("dir/damaged"));
    warnings.record(4, 3, "Connection to /home/alice/private was lost", entry("dir/failed"));
    expect(warnings.snapshot().map((w) => [w.code, w.entryPath])).toEqual([
      ["SPECIAL_FILE", "dir/socket"],
      ["UNREADABLE", "dir/unreadable"],
      ["INTEGRITY_MISMATCH", "dir/damaged"],
      ["TRANSFER_FAILED", "dir/failed"],
    ]);
    expect(JSON.stringify(warnings.snapshot())).not.toContain("/home/alice");
  });

  it("does not render absolute, traversal or direction/control bytes as path text", () => {
    const warnings = new TransferEntryWarnings();
    for (const [i, path] of [
      "/home/user/private",
      "src/../private",
      "C:\\private",
      "src/a\n\u202eb",
      Buffer.from([0x61, 0x2f, 0xff]),
    ].entries()) {
      warnings.record(i, 2, "", entry(path));
    }
    expect(warnings.snapshot().map((w) => w.entryPath)).toEqual([
      "Entry #1",
      "Entry #2",
      "Entry #3",
      "src/a%0A%E2%80%AEb",
      "a/%FF",
    ]);
  });

  it("bounds saved detail and counts remaining warnings", () => {
    const warnings = new TransferEntryWarnings();
    for (let i = 0; i < 103; i++) warnings.record(i, 2, "", entry("z".repeat(800)));
    expect(warnings.snapshot()).toHaveLength(101);
    expect(warnings.snapshot()[0]?.entryPath?.length).toBeLessThanOrEqual(512);
    expect(warnings.snapshot().at(-1)).toEqual({
      code: "ADDITIONAL_ENTRY_WARNINGS",
      message: "3 additional entries had warnings.",
    });
  });

  it("keeps the previous detailed reason when the resumed receiver can only replay FAILED", () => {
    const first = new TransferEntryWarnings();
    first.record(0, 3, "SOURCE_CHANGED", entry("dir/moved"));
    const resumed = new TransferEntryWarnings(first.snapshot());
    resumed.record(0, 3, "TRANSFER_FAILED", entry("dir/moved"));
    expect(resumed.snapshot()).toEqual(first.snapshot());
  });
});

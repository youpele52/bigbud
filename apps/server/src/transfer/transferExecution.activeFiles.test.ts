import { describe, expect, it } from "vitest";
import { TransferExecutionActiveFiles } from "./transferExecution.activeFiles.ts";

const entry = (index: number) => ({
  index,
  relativePath: new TextEncoder().encode(`folder/file-${index}.txt`),
  kind: 1,
  size: 10,
  mode: 0o644,
  mtimeNs: 0n,
  linkTarget: new Uint8Array(),
  skip: 0,
});

describe("transfer active file progress", () => {
  it("restores bounded rows and preserves delta savings on resume", () => {
    const active = new TransferExecutionActiveFiles([
      {
        index: 2,
        relativePath: "folder/file-2.txt",
        bytesDone: 4,
        bytesTotal: 10,
        savedByDelta: 3,
        state: "transferring",
      },
    ]);
    active.start(2, entry(2), 5);
    expect(active.snapshot()).toEqual([
      {
        index: 2,
        relativePath: "folder/file-2.txt",
        bytesDone: 5,
        bytesTotal: 10,
        savedByDelta: 3,
        state: "transferring",
      },
    ]);
  });

  it("keeps at most four rows and tracks per-index literal/copy and settlement data", () => {
    const active = new TransferExecutionActiveFiles();
    for (let index = 0; index < 4; index += 1) active.start(index, entry(index), 0);
    active.progress(1, 3, 2);
    expect(active.snapshot().find((row) => row.index === 1)).toMatchObject({
      relativePath: "folder/file-1.txt",
      bytesDone: 5,
      bytesTotal: 10,
      savedByDelta: 2,
      state: "transferring",
    });
    active.finish(1, 1, "");
    expect(active.snapshot().find((row) => row.index === 1)?.state).toBe("done");
    active.start(4, entry(4), 0);
    const rows = active.snapshot();
    expect(rows).toHaveLength(4);
    expect(rows.map((row) => row.index)).not.toContain(1);
    expect(rows).toContainEqual({
      index: 4,
      relativePath: "folder/file-4.txt",
      bytesDone: 0,
      bytesTotal: 10,
      savedByDelta: 0,
      state: "transferring",
    });
  });
});

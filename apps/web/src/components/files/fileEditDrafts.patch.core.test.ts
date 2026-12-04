import { describe, expect, it } from "vitest";

import { runPatchJob, sha256Hex, type BaseCache, type PatchJob } from "./fileEditDrafts.patch.core";

const utf8 = { encoding: "utf-8", bom: false, lineEnding: "lf" } as const;

async function job(overrides: Partial<PatchJob> = {}): Promise<PatchJob> {
  const base = "one\ntwo\nthree\n";
  return {
    key: "draft",
    baseHash: await sha256Hex(new TextEncoder().encode(base)),
    baseContents: base,
    baseFormat: utf8,
    targetFormat: utf8,
    contents: "one\nTWO\nthree\n",
    verified: false,
    limitBytes: 1024,
    limitLabel: "1 KiB",
    ...overrides,
  };
}

describe("E4d patch jobs (worker or inline)", () => {
  it("builds one edit and keeps the base's bytes for the next job", async () => {
    const cache: BaseCache = new Map();
    const result = await runPatchJob(await job(), cache, () => false);
    expect(result).toMatchObject({ kind: "patch", patch: { edits: [{ offset: 4 }] } });
    expect(cache.get("draft")?.bytes.byteLength).toBe(14);
    // The base is held: a later job needs no base text.
    const again = await runPatchJob(
      await job({ baseContents: undefined, verified: true }),
      cache,
      () => false,
    );
    expect(again.kind).toBe("patch");
  });

  it("asks for the base when it isn't held, and stops when cancelled", async () => {
    const cache: BaseCache = new Map();
    expect(await runPatchJob(await job({ baseContents: undefined }), cache, () => false)).toEqual({
      kind: "needBase",
    });
    expect(await runPatchJob(await job(), cache, () => true)).toEqual({ kind: "cancelled" });
  });

  it("refuses a base that doesn't re-encode to the file's bytes", async () => {
    const result = await runPatchJob(
      await job({ baseHash: "0".repeat(64) }),
      new Map(),
      () => false,
    );
    expect(result).toMatchObject({ kind: "refused" });
  });
});

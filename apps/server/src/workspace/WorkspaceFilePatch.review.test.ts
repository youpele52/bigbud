import { describe, expect, it } from "vitest";

import { runPatchSave, type PatchPort, type PatchState } from "./WorkspaceFilePatch.ts";
import { patchInputProblem } from "./WorkspaceFilePatch.guard.ts";
import {
  patchUploadCount,
  receivePatchUploadPart,
  takePatchUpload,
} from "./WorkspaceFilePatch.upload.ts";

const state = (overrides: Partial<PatchState> = {}): PatchState => ({
  uploadId: "u1",
  state: "uploading",
  received: 0,
  composed: 0,
  ...overrides,
});

/** A port whose every step answers from `answer`. */
function port(answer: (step: string) => PatchState): PatchPort & { calls: string[] } {
  const calls: string[] = [];
  const step = (name: string) => async () => {
    calls.push(name);
    return answer(name);
  };
  return {
    calls,
    partBytes: 4,
    begin: step("begin"),
    part: step("part"),
    compose: step("compose"),
    commit: step("commit"),
    status: step("status"),
    abort: async () => {
      calls.push("abort");
    },
    isTransient: () => false,
  };
}

const options = { inserted: new Uint8Array(8), resultSha256: "r".repeat(64), resultSize: 8 };

describe("runPatchSave review fixes", () => {
  it("restarts (bounded) instead of re-attaching when a step says the upload is unknown", async () => {
    // The owner keeps the upload in memory while its staged files vanished: begin(resume)
    // would hand back the same upload forever (finding 4).
    const fixture = port((step) =>
      step === "begin" ? state() : state({ refusal: "uploadUnknown" }),
    );
    const outcome = await runPatchSave(fixture, options);
    expect(outcome).toMatchObject({ kind: "failed" });
    expect(fixture.calls.filter((call) => call === "begin")).toHaveLength(3);
  });

  it("never loops on a host that keeps answering out of order", async () => {
    const fixture = port((step) =>
      step === "begin"
        ? state({ received: 8 })
        : state({ received: 8, refusal: "outOfOrder", state: "uploading" }),
    );
    const outcome = await runPatchSave(fixture, options);
    expect(outcome).toMatchObject({ kind: "failed" });
    expect(fixture.calls.length).toBeLessThan(200);
  });

  it("maps a commit refusal that may follow a landed commit to unknown (finding 5)", async () => {
    for (const refusal of ["uploadUnknown", "invalid", "patchMismatch"] as const) {
      const fixture = port((step) =>
        step === "commit"
          ? state({ state: "aborted", refusal })
          : state({ state: "composed", received: 8, composed: 8 }),
      );
      await expect(runPatchSave(fixture, options)).resolves.toMatchObject({ kind: "unknown" });
      expect(fixture.calls).not.toContain("abort");
    }
  });

  it("keeps a pre-commit refusal to a commit typed", async () => {
    const fixture = port((step) =>
      step === "commit"
        ? state({ state: "composed", refusal: "folderNotWritable" })
        : state({ state: "composed", received: 8, composed: 8 }),
    );
    await expect(runPatchSave(fixture, options)).resolves.toEqual({
      kind: "refused",
      refusal: "folderNotWritable",
    });
  });

  it("treats a commit conflict whose current hash is the result as saved", async () => {
    const fixture = port((step) =>
      step === "commit"
        ? state({ state: "aborted", refusal: "conflict", currentSha256: options.resultSha256 })
        : state({ state: "composed", received: 8, composed: 8 }),
    );
    await expect(runPatchSave(fixture, options)).resolves.toEqual({
      kind: "saved",
      resultSha256: options.resultSha256,
    });
  });
});

describe("patch uploads from the app (finding 1)", () => {
  it("holds parts, resumes from what it holds and hands the bytes to the save once", async () => {
    const operationId = `op-${crypto.randomUUID()}`;
    const part = (offset: number, data: number[]) =>
      receivePatchUploadPart({
        owner: "client:1",
        operationId,
        totalBytes: 6,
        offset,
        data: Uint8Array.from(data),
        maxBytes: 100,
      });
    expect(await part(3, [4, 5, 6])).toBe(0); // Never had it: start at 0.
    expect(await part(0, [1, 2, 3])).toBe(3);
    expect(takePatchUpload(operationId, 6)).toBeUndefined(); // Not complete yet.
    expect(await part(0, [1, 2, 3])).toBe(3); // A resent part replaces what it held.
    expect(await part(3, [4, 5, 6])).toBe(6);
    const taken = takePatchUpload(operationId, 6)!;
    expect(Array.from(taken.bytes)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(takePatchUpload(operationId, 6)).toBeUndefined();
    await expect(part(0, [9])).rejects.toThrow(/already running/);
    taken.release();
    expect(patchUploadCount()).toBe(0);
  });

  it("refuses sizes over the cap and drops an upload on abort", async () => {
    const operationId = `op-${crypto.randomUUID()}`;
    await expect(
      receivePatchUploadPart({
        owner: "client:1",
        operationId,
        totalBytes: 101,
        offset: 0,
        data: new Uint8Array(1),
        maxBytes: 100,
      }),
    ).rejects.toThrow(/inserts more than 100 bytes/);
    await receivePatchUploadPart({
      owner: "client:1",
      operationId,
      totalBytes: 4,
      offset: 0,
      data: new Uint8Array(2),
      maxBytes: 100,
    });
    expect(patchUploadCount()).toBe(1);
    await receivePatchUploadPart({
      owner: "client:1",
      operationId,
      totalBytes: 4,
      offset: 0,
      data: new Uint8Array(),
      abort: true,
      maxBytes: 100,
    });
    expect(patchUploadCount()).toBe(0);
  });
});

describe("patchInputProblem (finding 6)", () => {
  const patch = {
    baseSize: 1,
    resultSha256: "b".repeat(64),
    resultSize: 1,
    edits: [],
    inserted: "",
  };
  const input = { cwd: "/w", relativePath: "a", contents: "" };

  it("refuses a patch without a base hash, with createOnly or with contents", () => {
    expect(patchInputProblem({ ...input, patch })).toMatch(/base SHA-256/);
    expect(
      patchInputProblem({ ...input, patch, expectedSha256: "a".repeat(64), createOnly: true }),
    ).toMatch(/create/);
    expect(
      patchInputProblem({ ...input, patch, expectedSha256: "a".repeat(64), contents: "x" }),
    ).toMatch(/only its edits/);
    expect(patchInputProblem({ ...input, patch, expectedSha256: "a".repeat(64) })).toBeUndefined();
    expect(patchInputProblem(input)).toBeUndefined();
  });
});

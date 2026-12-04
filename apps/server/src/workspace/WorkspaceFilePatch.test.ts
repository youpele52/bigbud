import { createHash } from "node:crypto";

import { applyFilePatch, diffBytes } from "@bigbud/shared/filePatch";
import { describe, expect, it } from "vitest";

import { runPatchSave, type PatchPort, type PatchState } from "./WorkspaceFilePatch.ts";
import { checkPatchInput } from "./WorkspaceFilePatch.save.ts";

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const text = (value: string) => new TextEncoder().encode(value);
class Lost extends Error {}

/** A host that holds uploads like the agent and owner do, with injectable faults. */
function host(base: Uint8Array, result: Uint8Array) {
  const patch = diffBytes(base, result);
  let disk = base;
  const uploads = new Map<
    string,
    { received: Uint8Array; state: PatchState["state"]; composed: number }
  >();
  let next = 0;
  const faults: Array<(step: string) => void> = [];
  const calls: string[] = [];
  const view = (id: string, refusal?: PatchState["refusal"]): PatchState => {
    const upload = uploads.get(id);
    return {
      uploadId: id,
      state: upload?.state ?? "aborted",
      received: upload?.received.length ?? 0,
      composed: upload?.composed ?? 0,
      ...(refusal ? { refusal } : {}),
      ...(upload?.state === "committed" ? { resultSha256: sha(result) } : {}),
    };
  };
  const fault = (step: string) => {
    calls.push(step);
    faults.shift()?.(step);
  };
  const port: PatchPort = {
    partBytes: 4,
    begin: async (resume) => {
      fault("begin");
      if (resume) return uploads.has(resume) ? view(resume) : view(resume, "uploadUnknown");
      const id = `u${next++}`;
      uploads.set(id, { received: new Uint8Array(), state: "uploading", composed: 0 });
      return view(id);
    },
    part: async (id, offset, data) => {
      fault("part");
      const upload = uploads.get(id)!;
      if (offset > upload.received.length) return view(id, "outOfOrder");
      const joined = new Uint8Array(offset + data.length);
      joined.set(upload.received.subarray(0, offset));
      joined.set(data, offset);
      upload.received = joined;
      return view(id);
    },
    compose: async (id) => {
      fault("compose");
      const upload = uploads.get(id)!;
      if (sha(disk) !== sha(base)) {
        uploads.delete(id);
        return { ...view(id, "conflict"), currentSha256: sha(disk) };
      }
      upload.composed = Math.min(result.length, upload.composed + 8);
      upload.state = upload.composed === result.length ? "composed" : "composing";
      return view(id);
    },
    commit: async (id) => {
      fault("commit");
      const upload = uploads.get(id)!;
      if (upload.state !== "composed") throw new Error("commit before compose completed");
      disk = applyFilePatch(base, { ...patch, inserted: upload.received });
      upload.state = "committed";
      return view(id);
    },
    status: async (id) => {
      fault("status");
      return uploads.has(id) ? view(id) : view(id, "uploadUnknown");
    },
    abort: async (id) => {
      calls.push("abort");
      uploads.delete(id);
    },
    isTransient: (cause) => cause instanceof Lost,
  };
  return {
    port,
    patch,
    faults,
    calls,
    uploads,
    disk: () => disk,
    setDisk: (bytes: Uint8Array) => (disk = bytes),
  };
}

const save = (fixture: ReturnType<typeof host>, result: Uint8Array) =>
  runPatchSave(fixture.port, {
    inserted: fixture.patch.inserted,
    resultSha256: sha(result),
    resultSize: result.length,
    resumeDelayMs: () => 0,
  });

describe("runPatchSave (E4c)", () => {
  it("uploads in parts, composes in steps and commits", async () => {
    const base = text("The quick brown fox jumps over the lazy dog.");
    const result = text("The quick red fox, very quick, jumps over the lazy dog.");
    const fixture = host(base, result);
    const progress: string[] = [];
    const outcome = await runPatchSave(fixture.port, {
      inserted: fixture.patch.inserted,
      resultSha256: sha(result),
      resultSize: result.length,
      onProgress: (phase) => progress.push(phase),
    });
    expect(outcome).toEqual({ kind: "saved", resultSha256: sha(result) });
    expect(fixture.disk()).toEqual(result);
    const composeCalls = fixture.calls
      .map((step, index) => (step === "compose" ? index : -1))
      .filter((index) => index >= 0);
    const commitIndex = fixture.calls.indexOf("commit");
    expect(composeCalls.length).toBeGreaterThan(1);
    expect(composeCalls.at(-1)).toBeLessThan(commitIndex);
    expect(new Set(progress)).toEqual(new Set(["uploading", "writing", "committing"]));
  });

  it("resumes after a dropped connection from what the host holds", async () => {
    const base = text("0123456789");
    const result = text("01234abcdefghijklmnop56789");
    const fixture = host(base, result);
    // Part 2's reply is lost after the host stored it; part 3 never arrives.
    fixture.faults.push(
      () => undefined,
      () => undefined,
      () => {
        throw new Lost();
      },
    );
    await expect(save(fixture, result)).resolves.toMatchObject({ kind: "saved" });
    expect(fixture.disk()).toEqual(result);
    expect(fixture.calls.filter((call) => call === "begin")).toHaveLength(2);
  });

  it("starts over when the host forgot the upload (an agent restart that lost it)", async () => {
    const base = text("abc");
    const result = text("abXYZc");
    const fixture = host(base, result);
    fixture.faults.push(
      () => undefined,
      () => {
        fixture.uploads.clear();
        throw new Lost();
      },
    );
    await expect(save(fixture, result)).resolves.toMatchObject({ kind: "saved" });
    expect(fixture.disk()).toEqual(result);
  });

  it("reports a conflict with the host's hash and cleans up", async () => {
    const base = text("base");
    const result = text("base!");
    const fixture = host(base, result);
    fixture.setDisk(text("theirs"));
    await expect(save(fixture, result)).resolves.toEqual({
      kind: "conflict",
      currentSha256: sha(text("theirs")),
    });
    expect(fixture.calls).toContain("abort");
  });

  it("settles a lost commit reply by asking the host, never by committing blindly", async () => {
    const base = text("base");
    const result = text("base!");
    // The commit landed before its reply was lost: the status says so.
    const fixture = host(base, result);
    let commits = 0;
    const commit = fixture.port.commit;
    fixture.port.commit = async (id) => {
      commits += 1;
      await commit(id);
      throw new Lost();
    };
    await expect(save(fixture, result)).resolves.toMatchObject({ kind: "saved" });
    expect(commits).toBe(1);
    expect(fixture.calls).toContain("status");

    const forgotten = host(base, result);
    forgotten.port.commit = async (id) => {
      forgotten.uploads.delete(id);
      throw new Lost();
    };
    await expect(save(forgotten, result)).resolves.toMatchObject({ kind: "unknown" });
    expect(forgotten.calls).not.toContain("abort");
  });

  it("gives up as failed (nothing written) when the host never comes back", async () => {
    const base = text("abc");
    const result = text("abcd");
    const fixture = host(base, result);
    fixture.port.part = async () => {
      throw new Lost();
    };
    await expect(save(fixture, result)).resolves.toMatchObject({ kind: "failed" });
    expect(fixture.disk()).toEqual(base);
  });

  it("passes a host refusal through typed", async () => {
    const fixture = host(text("a"), text("ab"));
    fixture.port.begin = async () => ({
      uploadId: "",
      state: "aborted",
      received: 0,
      composed: 0,
      refusal: "hardLinked",
    });
    await expect(save(fixture, text("ab"))).resolves.toEqual({
      kind: "refused",
      refusal: "hardLinked",
    });
  });
});

describe("checkPatchInput", () => {
  const input = {
    cwd: "/w",
    relativePath: "a.txt",
    contents: "",
    operationId: "op-1",
    expectedSha256: "a".repeat(64),
    patch: {
      baseSize: 3,
      resultSha256: "b".repeat(64),
      resultSize: 4,
      edits: [{ offset: 1, deleteLength: 0, insertLength: 1 }],
      inserted: Buffer.from("X").toString("base64"),
    },
  };

  it("accepts a consistent patch and refuses everything else before dispatch", () => {
    expect(typeof checkPatchInput(input, 10)).toBe("object");
    for (const bad of [
      { ...input, contents: "x" },
      { ...input, expectedSha256: "nope" },
      { ...input, patch: { ...input.patch, resultSize: 5 } },
      { ...input, patch: { ...input.patch, insertedUpload: true } },
      {
        ...input,
        patch: { ...input.patch, edits: [{ offset: 3, deleteLength: 1, insertLength: 1 }] },
      },
    ])
      expect(typeof checkPatchInput(bad, 10)).toBe("string");
    expect(checkPatchInput(input, 3)).toBe("This file is too large to save here.");
  });
});

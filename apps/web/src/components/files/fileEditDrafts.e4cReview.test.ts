import { createHash } from "node:crypto";

import { applyFilePatch } from "@bigbud/shared/filePatch";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  changeFileEditDraft,
  fileEditKey,
  getFileEditDraft,
  observeFileEditRead,
} from "./fileEditDrafts";
import { saveDelayFor, SAVE_DELAY_MS } from "./fileEditDrafts.state";
import { uploadPatchInserted } from "./fileEditDrafts.upload";

const write = vi.hoisted(() => vi.fn());
const progress = vi.hoisted(() => vi.fn());
const upload = vi.hoisted(() => vi.fn());
vi.mock("../../rpc/nativeApi", () => ({
  readNativeApi: () => ({
    projects: { writeFile: write, writeFileProgress: progress, writeFileUpload: upload },
  }),
}));

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const capability = { mode: "guarded", maxBytes: 256 * 1024 * 1024, patch: true } as const;

function open(contents: string) {
  const bytes = new TextEncoder().encode(contents);
  const cwd = `/workspace/${crypto.randomUUID()}`;
  const executionTargetId = "ssh:host=box&transport=direct-ssh";
  observeFileEditRead({
    cwd,
    relativePath: "big.txt",
    executionTargetId,
    contents,
    sha256: sha(bytes),
    sizeBytes: bytes.length,
    textFormat: { encoding: "utf-8", bom: false, lineEnding: "lf" },
    edit: capability,
  });
  return { key: fileEditKey(cwd, "big.txt", executionTargetId), bytes };
}

/** A server that holds uploaded parts like `WorkspaceFilePatch.upload`. */
function holdUploads() {
  const held = new Map<string, Uint8Array>();
  upload.mockImplementation(async (input) => {
    if (input.abort) return { received: 0 };
    const current = held.get(input.operationId) ?? new Uint8Array(input.totalBytes);
    const data = new Uint8Array(Buffer.from(input.data, "base64"));
    current.set(data, input.offset);
    held.set(input.operationId, current);
    return { received: input.offset + data.length };
  });
  return held;
}

afterEach(() => {
  write.mockReset();
  progress.mockReset();
  upload.mockReset();
});

describe("E4c review: large patch saves from the app", () => {
  it("edits the first and last lines of a large file as two small inline edits", async () => {
    const lines = Array.from({ length: 50_000 }, (_, index) => `line ${index}\n`);
    const { key, bytes } = open(lines.join(""));
    write.mockResolvedValue({ relativePath: "big.txt" });
    changeFileEditDraft(key, ["FIRST\n", ...lines.slice(1, -1), "LAST\n"].join(""));
    await vi.waitFor(() => expect(write).toHaveBeenCalled(), { timeout: 5_000 });
    const input = write.mock.calls[0]![0];
    expect(input.patch.edits).toHaveLength(2);
    expect(input.patch.insertedUpload).toBeUndefined();
    const inserted = new Uint8Array(Buffer.from(input.patch.inserted, "base64"));
    const result = applyFilePatch(bytes, { ...input.patch, inserted });
    expect(sha(result)).toBe(input.patch.resultSha256);
    expect(upload).not.toHaveBeenCalled();
  });

  it("sends inserts over 1 MiB in upload parts before the save, never inline", async () => {
    const { key } = open("start\n");
    const held = holdUploads();
    write.mockResolvedValue({ relativePath: "big.txt" });
    const pasted = "x".repeat(9 * 1024 * 1024);
    changeFileEditDraft(key, `start\n${pasted}`);
    await vi.waitFor(() => expect(write).toHaveBeenCalled(), { timeout: 10_000 });
    const input = write.mock.calls[0]![0];
    expect(input.patch.insertedUpload).toBe(true);
    expect(input.patch.inserted).toBe("");
    // 9 MiB in 4 MiB parts: three part requests, each well under the WebSocket limit.
    expect(upload.mock.calls.filter(([part]) => !part.abort)).toHaveLength(3);
    for (const [part] of upload.mock.calls) expect(part.data.length).toBeLessThan(6_000_000);
    expect(held.get(input.operationId)?.length).toBe(pasted.length);
    await vi.waitFor(() => expect(getFileEditDraft(key)?.status).toBe("saved"), {
      timeout: 5_000,
    });
  });

  it("a lone surrogate stops the save without offering Save as UTF-8", async () => {
    const { key } = open("text\n");
    changeFileEditDraft(key, "text\ud800\n");
    await vi.waitFor(() => expect(getFileEditDraft(key)?.status).toBe("error"), {
      timeout: 3_000,
    });
    expect(getFileEditDraft(key)?.saveAsUtf8).toBe(false);
    expect(getFileEditDraft(key)?.message).toMatch(/broken character/);
    expect(write).not.toHaveBeenCalled();
  });
});

describe("uploadPatchInserted", () => {
  it("resends a failed part from what the server holds and restarts a lost upload", async () => {
    const held = holdUploads();
    const bytes = Uint8Array.from({ length: 10 }, (_, index) => index);
    let calls = 0;
    const real = upload.getMockImplementation()!;
    upload.mockImplementation(async (input) => {
      calls += 1;
      if (calls === 2) throw new Error("socket closed");
      // The server restarted after the third call: it holds nothing.
      if (calls === 4) {
        held.clear();
        return { received: 0 };
      }
      return real(input);
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await uploadPatchInserted(
        { projects: { writeFileUpload: upload } } as never,
        "op",
        bytes,
        () => {},
        4,
      );
    } finally {
      vi.useRealTimers();
    }
    expect(Array.from(held.get("op")!)).toEqual(Array.from(bytes));
  });

  it("waits longer before autosaving large drafts", () => {
    expect(saveDelayFor(10)).toBe(SAVE_DELAY_MS);
    expect(saveDelayFor(8 * 1024 * 1024)).toBeGreaterThan(SAVE_DELAY_MS);
  });
});

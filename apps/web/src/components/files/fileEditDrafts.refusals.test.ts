import { createHash } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  changeFileEditDraft,
  fileEditKey,
  getFileEditDraft,
  observeFileEditRead,
} from "./fileEditDrafts";

const write = vi.hoisted(() => vi.fn());
vi.mock("../ui/toast.manager", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("../../rpc/nativeApi", () => ({
  readNativeApi: () => ({
    projects: { writeFile: write, writeFileProgress: vi.fn(), writeFileUpload: vi.fn() },
  }),
}));

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const patchCapability = { mode: "guarded", maxBytes: 256 * 1024 * 1024, patch: true } as const;
const refused = (refusal: string, writeDisposition = "terminal") =>
  Object.assign(
    new Error("The host is missing a tool needed to verify or safely save this file."),
    {
      refusal,
      writeDisposition,
    },
  );

function open(
  contents: string,
  encoding = "utf-8",
  executionTargetId = "ssh:host=box&transport=direct-ssh",
) {
  const cwd = `/workspace/${crypto.randomUUID()}`;
  observeFileEditRead({
    cwd,
    relativePath: "notes.txt",
    executionTargetId,
    contents,
    sha256: sha(contents),
    sizeBytes: contents.length,
    textFormat: { encoding, bom: false, lineEnding: "lf" },
    edit: patchCapability,
  });
  return fileEditKey(cwd, "notes.txt", executionTargetId);
}

const settled = (key: string) =>
  vi.waitFor(() => expect(["saved", "error"]).toContain(getFileEditDraft(key)?.status), {
    timeout: 3_000,
  });

afterEach(() => write.mockReset());

describe("a refused Direct SSH patch save", () => {
  it("falls back once to the whole-file guarded save when the host lacks a tool", async () => {
    const key = open("one\n");
    write.mockRejectedValueOnce(refused("hostToolUnavailable"));
    write.mockResolvedValueOnce({ relativePath: "notes.txt", resultSha256: sha("two\n") });
    changeFileEditDraft(key, "two\n");
    await settled(key);
    expect(write).toHaveBeenCalledTimes(2);
    const [patch, whole] = write.mock.calls.map((call) => call[0]);
    expect(patch.patch).toBeDefined();
    expect(whole.patch).toBeUndefined();
    expect(whole.contents).toBe("two\n");
    expect(whole.expectedSha256).toBe(sha("one\n"));
    expect(whole.operationId).not.toBe(patch.operationId);
    expect(getFileEditDraft(key)?.status).toBe("saved");
    expect(getFileEditDraft(key)?.baseHash).toBe(sha("two\n"));
  });

  it("names the host and how to fix it, without Retry, when the fallback can't save either", async () => {
    const key = open("one\n");
    write.mockRejectedValueOnce(refused("hostToolUnavailable"));
    write.mockRejectedValueOnce(
      Object.assign(new Error("The guarded save did not return a successful receipt."), {
        writeDisposition: "terminal",
      }),
    );
    changeFileEditDraft(key, "two\n");
    await settled(key);
    const draft = getFileEditDraft(key)!;
    expect(draft.status).toBe("error");
    expect(draft.message).toContain("Install python3 (or the acl and attr packages) on box");
    expect(draft.message).toContain("Nothing was written");
    expect(draft.retryAllowed).toBe(false);
    expect(draft.contents).toBe("two\n");
  });

  it("reports an unknown fallback outcome rather than the refusal", async () => {
    const key = open("one\n");
    write.mockRejectedValueOnce(refused("hostToolUnavailable"));
    write.mockRejectedValueOnce(
      Object.assign(new Error("The guarded save could not be confirmed."), {
        writeDisposition: "unknown",
      }),
    );
    changeFileEditDraft(key, "two\n");
    await settled(key);
    expect(getFileEditDraft(key)?.message).toContain("Save outcome unknown");
    expect(getFileEditDraft(key)?.retryAllowed).toBe(false);
  });

  it.each([
    ["a file not in UTF-8", "one\n", "shift_jis", "ssh:host=box&transport=direct-ssh"],
    ["a file over 512 KiB", "a".repeat(600 * 1024), "utf-8", "ssh:host=box&transport=direct-ssh"],
    ["the remote agent", "one\n", "utf-8", "ssh:host=box&transport=agent"],
  ])("never falls back for %s", async (_, contents, encoding, target) => {
    const key = open(contents, encoding, target);
    write.mockRejectedValueOnce(refused("hostToolUnavailable"));
    changeFileEditDraft(key, `${contents}x`);
    await settled(key);
    expect(write).toHaveBeenCalledTimes(1);
    expect(getFileEditDraft(key)?.status).toBe("error");
  });

  it.each([
    ["fileNotWritable", false],
    ["hardLinked", false],
    ["extendedAttributes", false],
    ["insufficientSpace", true],
    ["busy", true],
  ])("offers Retry for %s only when retrying can help: %s", async (refusal, retry) => {
    const key = open("one\n");
    write.mockRejectedValueOnce(refused(refusal));
    changeFileEditDraft(key, "two\n");
    await settled(key);
    expect(write).toHaveBeenCalledTimes(1);
    expect(getFileEditDraft(key)?.retryAllowed).toBe(retry);
    expect(getFileEditDraft(key)?.message).toContain("Nothing was written");
  });
});

/**
 * Regression for 4e45c7cfa7 ("Fixed remote saves on Linux hosts without acl and attr"): after a
 * permanent refusal the draft showed "The file still matches the original version. Review and
 * retry to save your draft." with a Retry save that could never succeed. The draft state after
 * every permanent refusal (and after a refused whole-file fallback) must say what to fix and
 * offer no Retry, including when a read that started before the refusal lands afterwards.
 */
import { createHash } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  changeFileEditDraft,
  fileEditKey,
  getFileEditDraft,
  observeFileEditRead,
} from "./fileEditDrafts";
import {
  CHECKED_AFTER_REFUSAL_MESSAGE,
  requestFileEditCheckDisk,
} from "./fileEditDrafts.refusalReads";

const write = vi.hoisted(() => vi.fn());
vi.mock("../ui/toast.manager", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("../../rpc/nativeApi", () => ({
  readNativeApi: () => ({
    projects: { writeFile: write, writeFileProgress: vi.fn(), writeFileUpload: vi.fn() },
  }),
}));

const DIRECT = "ssh:host=box&transport=direct-ssh";
const STILL_MATCHES = "still matches the original version";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const refused = (refusal: string) =>
  Object.assign(new Error("The host refused the save."), {
    refusal,
    writeDisposition: "terminal",
  });

function read(cwd: string, contents: string, readEpoch?: number) {
  observeFileEditRead({
    cwd,
    relativePath: "notes.txt",
    executionTargetId: DIRECT,
    contents,
    sha256: sha(contents),
    sizeBytes: contents.length,
    textFormat: { encoding: "utf-8", bom: false, lineEnding: "lf" },
    edit: { mode: "guarded", maxBytes: 256 * 1024 * 1024, patch: true },
    ...(readEpoch === undefined ? {} : { readEpoch }),
  });
}

function open() {
  const cwd = `/workspace/${crypto.randomUUID()}`;
  read(cwd, "one\n");
  return { cwd, key: fileEditKey(cwd, "notes.txt", DIRECT) };
}

const settled = (key: string) =>
  vi.waitFor(() => expect(["saved", "error"]).toContain(getFileEditDraft(key)?.status), {
    timeout: 3_000,
  });

function expectPermanent(key: string) {
  const draft = getFileEditDraft(key)!;
  expect(draft.status).toBe("error");
  expect(draft.retryAllowed).toBe(false);
  expect(draft.message).not.toContain(STILL_MATCHES);
  expect(draft.message).toContain("Nothing was written");
  expect(draft.message).toContain("Check disk");
  expect(draft.contents).toBe("two\n");
}

afterEach(() => write.mockReset());

describe("regression 4e45c7cfa7: draft state after a permanent refusal", () => {
  it.each([
    "extendedAttributes",
    "hardLinked",
    "foreignOwner",
    "notRegular",
    "fileNotWritable",
    "folderNotWritable",
    "tooLarge",
  ])("%s: no Retry and no 'still matches' copy", async (refusal) => {
    const { key } = open();
    write.mockRejectedValueOnce(refused(refusal));
    changeFileEditDraft(key, "two\n");
    await settled(key);
    expect(write).toHaveBeenCalledTimes(1);
    expectPermanent(key);
  });

  it("hostToolUnavailable with a refused fallback: names the workspace, no Retry", async () => {
    const { key } = open();
    write.mockRejectedValueOnce(refused("hostToolUnavailable"));
    write.mockRejectedValueOnce(refused("hostToolUnavailable"));
    changeFileEditDraft(key, "two\n");
    await settled(key);
    expect(write).toHaveBeenCalledTimes(2);
    expectPermanent(key);
    expect(getFileEditDraft(key)!.message).toContain("on box");
  });

  it("a read that started before the refusal never turns it into 'still matches' + Retry", async () => {
    const { cwd, key } = open();
    const before = getFileEditDraft(key)!.verificationEpoch;
    write.mockRejectedValueOnce(refused("hostToolUnavailable"));
    write.mockRejectedValueOnce(refused("hostToolUnavailable"));
    changeFileEditDraft(key, "two\n");
    await settled(key);
    expect(getFileEditDraft(key)!.verificationEpoch).toBeGreaterThan(before);
    read(cwd, "one\n", before);
    expectPermanent(key);
    // Autosave never retries a permanent refusal on its own.
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("the user's further typing does not re-offer a doomed save either", async () => {
    const { key } = open();
    write.mockRejectedValueOnce(refused("hostToolUnavailable"));
    write.mockRejectedValueOnce(refused("hostToolUnavailable"));
    changeFileEditDraft(key, "two\n");
    await settled(key);
    changeFileEditDraft(key, "three\n");
    const draft = getFileEditDraft(key)!;
    expect(draft.status).toBe("error");
    expect(draft.message).not.toContain(STILL_MATCHES);
    expect(draft.retryAllowed).toBe(false);
  });

  it("an automatic refresh after the refusal keeps the refusal message and no Retry", async () => {
    const { cwd, key } = open();
    write.mockRejectedValueOnce(refused("hostToolUnavailable"));
    write.mockRejectedValueOnce(refused("hostToolUnavailable"));
    changeFileEditDraft(key, "two\n");
    await settled(key);
    const message = getFileEditDraft(key)!.message;
    // Panel refreshes and watchers read with the current epoch, like a user's Check disk.
    for (let i = 0; i < 3; i++) read(cwd, "one\n", getFileEditDraft(key)!.verificationEpoch);
    read(cwd, "one\n");
    expectPermanent(key);
    expect(getFileEditDraft(key)!.message).toBe(message);
  });

  it.each(["extendedAttributes", "hardLinked", "fileNotWritable"])(
    "%s: an automatic refresh keeps Retry off",
    async (refusal) => {
      const { cwd, key } = open();
      write.mockRejectedValueOnce(refused(refusal));
      changeFileEditDraft(key, "two\n");
      await settled(key);
      read(cwd, "one\n", getFileEditDraft(key)!.verificationEpoch);
      expectPermanent(key);
    },
  );

  it("only the user's Check disk re-offers Retry, without the bug's copy", async () => {
    const { cwd, key } = open();
    write.mockRejectedValueOnce(refused("hostToolUnavailable"));
    write.mockRejectedValueOnce(refused("hostToolUnavailable"));
    changeFileEditDraft(key, "two\n");
    await settled(key);
    requestFileEditCheckDisk(key);
    read(cwd, "one\n", getFileEditDraft(key)!.verificationEpoch);
    const draft = getFileEditDraft(key)!;
    expect(draft.retryAllowed).toBe(true);
    expect(draft.message).toBe(CHECKED_AFTER_REFUSAL_MESSAGE);
    expect(draft.message).not.toContain(STILL_MATCHES);
    expect(draft.contents).toBe("two\n");
    // The check is used once: a refusal after the retry needs a new Check disk.
    write.mockRejectedValueOnce(refused("extendedAttributes"));
    const { retryFileEditDraft } = await import("./fileEditDrafts");
    retryFileEditDraft(key);
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(3), { timeout: 3_000 });
    await settled(key);
    read(cwd, "one\n", getFileEditDraft(key)!.verificationEpoch);
    expectPermanent(key);
  });
});

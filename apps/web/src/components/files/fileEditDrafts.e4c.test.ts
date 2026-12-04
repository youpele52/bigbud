import { createHash } from "node:crypto";

import { applyFilePatch } from "@bigbud/shared/filePatch";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  changeFileEditDraft,
  fileEditKey,
  getFileEditDraft,
  observeFileEditRead,
  saveFileEditDraftAsUtf8,
} from "./fileEditDrafts";

const write = vi.hoisted(() => vi.fn());
const progress = vi.hoisted(() => vi.fn());
const addToast = vi.hoisted(() => vi.fn());
vi.mock("../ui/toast.manager", () => ({ toastManager: { add: addToast } }));
vi.mock("../../rpc/nativeApi", () => ({
  readNativeApi: () => ({
    projects: { writeFile: write, writeFileProgress: progress, writeFileUpload: vi.fn() },
  }),
}));

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const patchCapability = { mode: "guarded", maxBytes: 256 * 1024 * 1024, patch: true } as const;

function open(
  bytes: Uint8Array,
  contents: string,
  textFormat: { encoding: string; bom: boolean; lineEnding: "lf" | "crlf" },
  edit: { mode: "guarded"; maxBytes: number; patch?: true } = patchCapability,
  executionTargetId = "ssh:host=box&transport=direct-ssh",
) {
  const cwd = `/workspace/${crypto.randomUUID()}`;
  const relativePath = "notes.txt";
  observeFileEditRead({
    cwd,
    relativePath,
    executionTargetId,
    contents,
    sha256: sha(bytes),
    sizeBytes: bytes.length,
    textFormat,
    edit,
  });
  return fileEditKey(cwd, relativePath, executionTargetId);
}

/** What the host would have on disk after applying the sent patch. */
function applied(base: Uint8Array) {
  const input = write.mock.calls.at(-1)![0];
  const inserted = new Uint8Array(Buffer.from(input.patch.inserted, "base64"));
  return { input, bytes: applyFilePatch(base, { ...input.patch, inserted }) };
}

const settle = () =>
  vi.waitFor(() => expect(write).toHaveBeenCalled(), { timeout: 3_000, interval: 20 });

afterEach(() => {
  write.mockReset();
  progress.mockReset();
  addToast.mockReset();
});

describe("E4c patch saves from drafts", () => {
  it("sends a one-line edit as a patch against the loaded bytes", async () => {
    const base = new TextEncoder().encode("one\ntwo\nthree\n");
    const key = open(base, "one\ntwo\nthree\n", {
      encoding: "utf-8",
      bom: false,
      lineEnding: "lf",
    });
    write.mockResolvedValue({ relativePath: "notes.txt" });
    changeFileEditDraft(key, "one\n2\nthree\n");
    await settle();
    const { input, bytes } = applied(base);
    expect(input.contents).toBe("");
    expect(input.expectedSha256).toBe(sha(base));
    expect(input.patch.edits).toEqual([{ offset: 4, deleteLength: 3, insertLength: 1 }]);
    expect(new TextDecoder().decode(bytes)).toBe("one\n2\nthree\n");
    expect(input.patch.resultSha256).toBe(sha(bytes));
    await vi.waitFor(() => expect(getFileEditDraft(key)?.status).toBe("saved"));
    expect(getFileEditDraft(key)?.baseHash).toBe(sha(bytes));
  });

  it("writes Shift_JIS back in Shift_JIS, with typed line breaks as CRLF", async () => {
    const base = Uint8Array.from([0x82, 0xb1, 0x82, 0xf1, 0x0d, 0x0a]);
    const key = open(base, "こん\r\n", { encoding: "shift_jis", bom: false, lineEnding: "crlf" });
    write.mockResolvedValue({ relativePath: "notes.txt" });
    changeFileEditDraft(key, "こん\r\nにちは\n");
    await settle();
    const { bytes } = applied(base);
    expect(new TextDecoder("shift_jis").decode(bytes)).toBe("こん\r\nにちは\r\n");
  });

  it("keeps a UTF-16 byte order mark", async () => {
    const base = Uint8Array.from([0xff, 0xfe, 0x61, 0x00, 0x0a, 0x00]);
    const key = open(base, "a\n", { encoding: "utf-16le", bom: true, lineEnding: "lf" });
    write.mockResolvedValue({ relativePath: "notes.txt" });
    changeFileEditDraft(key, "ab\n");
    await settle();
    const { bytes } = applied(base);
    expect(Array.from(bytes)).toEqual([0xff, 0xfe, 0x61, 0x00, 0x62, 0x00, 0x0a, 0x00]);
  });

  it("stops at a character the encoding can't hold and offers Save as UTF-8", async () => {
    const base = Uint8Array.from([0x82, 0xb1, 0x0a]);
    const key = open(base, "こ\n", { encoding: "shift_jis", bom: false, lineEnding: "lf" });
    write.mockResolvedValue({ relativePath: "notes.txt" });
    changeFileEditDraft(key, "こ 😀\n");
    await vi.waitFor(() => expect(getFileEditDraft(key)?.saveAsUtf8).toBe(true), {
      timeout: 3_000,
    });
    expect(write).not.toHaveBeenCalled();
    expect(getFileEditDraft(key)?.message).toContain("Save as UTF-8");
    saveFileEditDraftAsUtf8(key);
    await settle();
    const { bytes } = applied(base);
    expect(new TextDecoder().decode(bytes)).toBe("こ 😀\n");
    await vi.waitFor(() => expect(getFileEditDraft(key)?.status).toBe("saved"));
  });

  it("shows a host refusal with its reason and allows a retry", async () => {
    const base = new TextEncoder().encode("a");
    const key = open(base, "a", { encoding: "utf-8", bom: false, lineEnding: "none" as "lf" });
    write.mockRejectedValue(
      Object.assign(new Error("Not enough free space on the host to save this file."), {
        refusal: "insufficientSpace",
        writeDisposition: "terminal",
      }),
    );
    changeFileEditDraft(key, "ab");
    await vi.waitFor(() => expect(getFileEditDraft(key)?.status).toBe("error"), {
      timeout: 3_000,
    });
    const draft = getFileEditDraft(key)!;
    expect(draft.message).toContain("Not enough free space");
    expect(draft.retryAllowed).toBe(true);
    expect(draft.needsVerification).toBe(false);
  });

  it.each([
    ["direct-ssh", "extendedAttributes", "terminal", true],
    ["direct-ssh", "hostToolUnavailable", "terminal", true],
    ["direct-ssh", "extendedAttributes", "unknown", false],
    ["direct-ssh", "fileNotWritable", "terminal", false],
    ["agent", "extendedAttributes", "terminal", false],
  ])(
    "only suggests the remote agent for a safe-to-retry direct SSH refusal: %s %s %s",
    async (transport, refusal, writeDisposition, notify) => {
      const key = open(
        new TextEncoder().encode("base"),
        "base",
        { encoding: "utf-8", bom: false, lineEnding: "lf" },
        patchCapability,
        `ssh:host=box&transport=${transport}`,
      );
      write.mockRejectedValue(
        Object.assign(new Error("Save refused"), { refusal, writeDisposition }),
      );
      changeFileEditDraft(key, "edited");
      await vi.waitFor(() => expect(getFileEditDraft(key)?.status).toBe("error"), {
        timeout: 3_000,
      });
      expect(getFileEditDraft(key)?.contents).toBe("edited");
      if (notify) {
        expect(addToast).toHaveBeenCalledExactlyOnceWith({
          type: "warning",
          title: "Your changes couldn't be saved",
          description: expect.objectContaining({
            props: expect.objectContaining({
              children: [
                "Your draft is retained. Copy your edits, then reconnect to this workspace using the bigbud remote agent.",
                " ",
                expect.objectContaining({
                  props: expect.objectContaining({
                    to: "/settings/remote",
                    hash: "remote-agents",
                    children: "Open Remote settings",
                  }),
                }),
              ],
            }),
          }),
        });
        expect(getFileEditDraft(key)?.message).toContain("Nothing was written");
      } else {
        expect(addToast).not.toHaveBeenCalled();
      }
    },
  );

  it("refuses to patch when the loaded text doesn't re-encode to the disk bytes", async () => {
    const key = open(new TextEncoder().encode("abc"), "abX", {
      encoding: "utf-8",
      bom: false,
      lineEnding: "lf",
    });
    changeFileEditDraft(key, "abXY");
    await vi.waitFor(() => expect(getFileEditDraft(key)?.status).toBe("error"), {
      timeout: 3_000,
    });
    expect(write).not.toHaveBeenCalled();
    expect(getFileEditDraft(key)?.message).toContain("Reload the file");
  });

  it("an older backend still gets a whole UTF-8 save", async () => {
    const base = new TextEncoder().encode("old");
    const key = open(
      base,
      "old",
      { encoding: "utf-8", bom: false, lineEnding: "lf" },
      {
        mode: "guarded",
        maxBytes: 512 * 1024,
      },
    );
    write.mockResolvedValue({ relativePath: "notes.txt" });
    changeFileEditDraft(key, "new");
    await settle();
    const input = write.mock.calls.at(-1)![0];
    expect(input.contents).toBe("new");
    expect(input.patch).toBeUndefined();
  });
});

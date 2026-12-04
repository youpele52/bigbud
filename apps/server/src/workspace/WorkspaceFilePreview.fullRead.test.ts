import { describe, expect, it, vi } from "vitest";

// A tiny delivery limit, so the JSON-length rule is exercised without 128 MiB of text.
vi.mock("./WorkspaceFileFullRead.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./WorkspaceFileFullRead.ts")>()),
  FULL_READ_TEXT_DELIVERY_MAX_BYTES: 64,
}));
const decodeFailure = vi.hoisted(() => ({ next: undefined as Error | undefined }));
vi.mock("./WorkspaceFileText.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./WorkspaceFileText.ts")>();
  return {
    ...actual,
    decodeWorkspaceFileAsync: (...args: Parameters<typeof actual.decodeWorkspaceFileAsync>) => {
      const failure = decodeFailure.next;
      decodeFailure.next = undefined;
      return failure ? Promise.reject(failure) : actual.decodeWorkspaceFileAsync(...args);
    },
  };
});

import { previewFromFullRead, TOO_LARGE_HEAD_CHARS } from "./WorkspaceFilePreview.fullRead.ts";

const ascii = (value: string) => new TextEncoder().encode(value);
const complete = (bytes: Uint8Array) =>
  ({ kind: "complete", bytes, sha256: "f".repeat(64), access: {} }) as const;
const guarded = () => ({ mode: "guarded", maxBytes: 512 * 1024 }) as const;

describe("E4b full-read previews at the delivery limit", () => {
  it("sends text whose JSON reply fits whole, with its hash and capability", async () => {
    await expect(previewFromFullRead(complete(ascii("short text\n")), guarded)).resolves.toEqual({
      contents: "short text\n",
      sizeBytes: 11,
      truncated: false,
      sha256: "f".repeat(64),
      edit: guarded(),
      textFormat: { encoding: "utf-8", bom: false, lineEnding: "lf", lossless: true },
    });
  });

  it("opens text whose escaped JSON exceeds the limit as its start, read only", async () => {
    // 40 bytes, but every quote doubles in JSON: past the 64-byte limit.
    const quotes = ascii('"'.repeat(40));
    const preview = await previewFromFullRead(complete(quotes), guarded);
    expect(preview).toEqual({
      contents: '"'.repeat(40),
      sizeBytes: 40,
      truncated: true,
      edit: { mode: "readOnly", maxBytes: 0, reason: "tooLarge", limitBytes: 64 },
      textFormat: { encoding: "utf-8", bom: false, lineEnding: "none" },
    });
    expect(TOO_LARGE_HEAD_CHARS).toBe(1024 * 1024);
  });

  it("opens text too long for a JavaScript string as too large, without text", async () => {
    decodeFailure.next = new RangeError("Invalid string length");
    await expect(previewFromFullRead(complete(ascii("any")), guarded)).resolves.toEqual({
      contents: "",
      sizeBytes: 3,
      truncated: true,
      edit: { mode: "readOnly", maxBytes: 0, reason: "tooLarge", limitBytes: 64 },
    });
  });

  it("surfaces any other decode failure as itself", async () => {
    decodeFailure.next = new Error("cancelled");
    await expect(previewFromFullRead(complete(ascii("any")), guarded)).rejects.toThrow("cancelled");
    decodeFailure.next = new RangeError("Offset is outside the bounds of the DataView");
    await expect(previewFromFullRead(complete(ascii("any")), guarded)).rejects.toThrow(
      "outside the bounds",
    );
  });

  it("counts the reply in UTF-8 bytes, not characters", async () => {
    // 30 characters (32 in JSON) but 92 UTF-8 bytes: past the 64-byte limit.
    const preview = await previewFromFullRead(complete(ascii("€".repeat(30))), guarded);
    expect(preview).toMatchObject({ truncated: true, edit: { reason: "tooLarge" } });
  });

  it("shows a changing file's latest start read only, and a binary one without text", async () => {
    await expect(
      previewFromFullRead(
        { kind: "changing", head: ascii("log line 1\nlog li"), sizeBytes: 900, access: {} },
        guarded,
      ),
    ).resolves.toEqual({
      contents: "log line 1\nlog li",
      sizeBytes: 900,
      truncated: true,
      edit: { mode: "readOnly", maxBytes: 0, reason: "fileChanging" },
      textFormat: { encoding: "utf-8", bom: false, lineEnding: "lf" },
    });
    await expect(
      previewFromFullRead(
        {
          kind: "changing",
          head: Uint8Array.of(0x7f, 0x45, 0x4c, 0x46, 1),
          sizeBytes: 9,
          access: {},
        },
        guarded,
      ),
    ).resolves.toMatchObject({ contents: "", edit: { reason: "binary" } });
  });
});

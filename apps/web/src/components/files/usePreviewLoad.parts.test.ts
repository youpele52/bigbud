import { describe, expect, it, vi } from "vitest";

import { readPreviewTextParts } from "./usePreviewLoad.parts";

const parts = { handle: "preview-1", count: 3, chars: 9 };

function api(readFilePreviewPart: ReturnType<typeof vi.fn>) {
  return { projects: { readFilePreviewPart } } as never;
}

describe("E4d preview text in parts", () => {
  it("joins the parts in order, retrying a failed part, and reports progress", async () => {
    const texts = ["abc", "def", "ghi"];
    let failedOnce = false;
    const read = vi.fn(async ({ index }: { index: number }) => {
      if (index === 1 && !failedOnce) {
        failedOnce = true;
        throw new Error("lost reply");
      }
      return { text: texts[index]! };
    });
    const progress = vi.fn();
    await expect(
      readPreviewTextParts(api(read), parts, new AbortController().signal, progress),
    ).resolves.toBe("abcdefghi");
    expect(read.mock.calls.map(([input]) => input.index)).toEqual([0, 1, 1, 2]);
    expect(progress).toHaveBeenLastCalledWith(9, 9);
  });

  it("releases the held text when it stops early", async () => {
    const read = vi.fn(async (input: { index: number; release?: boolean }) => {
      if (input.release) return { text: "" };
      throw new Error("gone");
    });
    await expect(
      readPreviewTextParts(api(read), parts, new AbortController().signal),
    ).rejects.toThrow("gone");
    expect(read).toHaveBeenLastCalledWith({ handle: "preview-1", index: 0, release: true });
  });

  it("refuses a text that arrived incomplete", async () => {
    const read = vi.fn(async () => ({ text: "x" }));
    await expect(
      readPreviewTextParts(api(read), parts, new AbortController().signal),
    ).rejects.toThrow(/incomplete/);
  });
});

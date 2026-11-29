import "../../index.css";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { AGENT, DIRECT_SSH, e4dPreview, mocks, resetE4dMocks } from "./FilePreview.e4d.fixtures";

const unknown = {
  contents: "",
  truncated: true,
  sizeBytes: 7,
  edit: { mode: "readOnly", maxBytes: 0, reason: "encodingUnknown" },
};
const cyrillic = {
  contents: "Привет\n",
  truncated: false,
  sizeBytes: 7,
  sha256: "a".repeat(64),
  edit: { mode: "readOnly", maxBytes: 0, reason: "encodingNotSaveable" },
  textFormat: { encoding: "windows-1251", bom: false, lineEnding: "lf", lossless: false },
};

describe("E4d encodings, parts and the Direct SSH changed-on-disk hint", () => {
  beforeEach(() => resetE4dMocks());

  it("reopens an unidentified file with the chosen encoding", async () => {
    mocks.read.mockImplementation(async (input: { encoding?: string }) =>
      input.encoding === "windows-1251" ? cyrillic : unknown,
    );
    const mounted = await render(e4dPreview("ru.txt", AGENT));
    try {
      await page.getByRole("button", { name: "Reopen with encoding…" }).click();
      await page.getByRole("menuitemradio", { name: "Cyrillic (Windows-1251)" }).click();
      await expect.element(page.getByText("Привет")).toBeVisible();
      expect(mocks.read).toHaveBeenLastCalledWith(
        expect.objectContaining({ encoding: "windows-1251", delivery: "parts" }),
        expect.anything(),
      );
      // The status line names the encoding and is the menu to reopen again.
      const status = page.getByRole("button", { name: /Encoding: Windows-1251 · LF/ });
      await status.click();
      await page.getByRole("menuitem", { name: "Detect automatically" }).click();
      await expect
        .element(page.getByRole("button", { name: "Reopen with encoding…" }))
        .toBeVisible();
      expect(mocks.read.mock.calls.at(-1)![0].encoding).toBeUndefined();
    } finally {
      await mounted.unmount();
    }
  });

  it("reads a large text in parts", async () => {
    mocks.read.mockResolvedValue({
      contents: "",
      truncated: false,
      sizeBytes: 18,
      sha256: "b".repeat(64),
      textParts: { handle: "preview-1", count: 3, chars: 18 },
      edit: { mode: "readOnly", maxBytes: 0, reason: "fileNotWritable" },
      textFormat: { encoding: "utf-8", bom: false, lineEnding: "lf", lossless: true },
    });
    const texts = ["first\n", "second", "\nthird"];
    mocks.part.mockImplementation(async ({ index }: { index: number }) => ({ text: texts[index] }));
    const mounted = await render(e4dPreview("parts.txt", AGENT));
    try {
      await expect.element(page.getByText("third")).toBeVisible();
      await expect.element(page.getByText("second")).toBeVisible();
      expect(mocks.part.mock.calls.map(([input]) => input.index)).toEqual([0, 1, 2]);
    } finally {
      await mounted.unmount();
    }
  });

  it("flags a large Direct SSH file that changed on disk from its polled version", async () => {
    mocks.read.mockResolvedValue({
      contents: "big\n",
      truncated: false,
      sizeBytes: 6 * 1024 * 1024,
      sha256: "c".repeat(64),
      edit: { mode: "readOnly", maxBytes: 0, reason: "fileNotWritable" },
      textFormat: { encoding: "utf-8", bom: false, lineEnding: "lf", lossless: true },
    });
    let version = "v1";
    mocks.stat.mockImplementation(async () => ({ version, sizeBytes: 6 * 1024 * 1024 }));
    const mounted = await render(e4dPreview("log.txt", DIRECT_SSH));
    try {
      await expect.element(page.getByText("big")).toBeVisible();
      await vi.waitFor(() => expect(mocks.stat).toHaveBeenCalled());
      version = "v2";
      await expect
        .element(page.getByText("This file changed on disk."), { timeout: 10_000 })
        .toBeVisible();
      expect(mocks.stat).toHaveBeenLastCalledWith(
        expect.objectContaining({ relativePath: "log.txt", executionTargetId: DIRECT_SSH }),
      );
      // The large file isn't re-read by itself; Reload does it.
      expect(mocks.read).toHaveBeenCalledTimes(1);
      await page.getByRole("button", { name: "Reload" }).click();
      await vi.waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
    } finally {
      await mounted.unmount();
    }
  }, 20_000);

  it("never polls an agent file (the agent pushes watcher notices)", async () => {
    mocks.read.mockResolvedValue({ ...cyrillic, textFormat: { ...cyrillic.textFormat } });
    const mounted = await render(e4dPreview("agent.txt", AGENT));
    try {
      await expect.element(page.getByText("Привет")).toBeVisible();
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(mocks.stat).not.toHaveBeenCalled();
    } finally {
      await mounted.unmount();
    }
  });
});

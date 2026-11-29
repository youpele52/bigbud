import "../../index.css";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { AGENT, e4dPreview, mocks, resetE4dMocks, sha256 } from "./FilePreview.e4d.fixtures";
import { patchJobRunner } from "./fileEditDrafts.patch.client";

const LINE = "const value = 'abcdefghijklmnopqrstuvwxyz0123456789'; // filler\n";

function bigText(lines: number) {
  return LINE.repeat(lines);
}

async function mockRead(text: string) {
  const bytes = new TextEncoder().encode(text);
  mocks.read.mockResolvedValue({
    contents: text,
    truncated: false,
    sizeBytes: bytes.byteLength,
    sha256: await sha256(bytes),
    edit: { mode: "guarded", maxBytes: 1024 ** 3, patch: true },
    textFormat: { encoding: "utf-8", bom: false, lineEnding: "lf", lossless: true },
  });
}

describe("E4d large-file editing", () => {
  beforeEach(() => {
    resetE4dMocks();
    mocks.write.mockResolvedValue({ relativePath: "edited.ts" });
  });

  it("edits one line of a 4 MiB file and saves it as a one-edit patch from the worker", async () => {
    const text = bigText(Math.ceil((4 * 1024 * 1024) / LINE.length));
    await mockRead(text);
    const mounted = await render(e4dPreview("four-mib.ts", AGENT));
    try {
      await vi.waitFor(
        () => expect(page.getByRole("button", { name: "Edit file" })).toBeVisible(),
        {
          timeout: 15_000,
        },
      );
      await page.getByRole("button", { name: "Edit file" }).click();
      await vi.waitFor(() =>
        expect(document.querySelector("[data-large-line='3']")).not.toBeNull(),
      );
      (document.querySelector("[data-large-line='3']") as HTMLElement).click();
      const editor = page.getByRole("textbox", { name: "Edit line 3" });
      await expect.element(editor).toBeVisible();
      await userEvent.keyboard("{End}X{Enter}");
      await expect.element(page.getByRole("textbox", { name: "Edit line 4" })).toBeVisible();
      await userEvent.keyboard("{Escape}");
      // Large drafts wait 2.5 s for a pause in typing before saving.
      await vi.waitFor(() => expect(mocks.write).toHaveBeenCalled(), { timeout: 10_000 });
      const call = mocks.write.mock.calls.at(-1)![0];
      const lineEnd = LINE.length * 3 - 1;
      expect(call.patch.edits).toEqual([{ offset: lineEnd, deleteLength: 0, insertLength: 1 }]);
      expect(atob(call.patch.inserted)).toBe("X");
      expect(call.patch.resultSize).toBe(new TextEncoder().encode(text).byteLength + 1);
      // The encode, diff and hashes ran in the patch worker, not on the main thread.
      expect(patchJobRunner()).toBe("worker");
    } finally {
      await mounted.unmount();
    }
  }, 40_000);

  it("joins a line into the previous one with Backspace at its start", async () => {
    const text = bigText(Math.ceil((300 * 1024) / LINE.length));
    await mockRead(text);
    const mounted = await render(e4dPreview("join.ts", AGENT));
    try {
      await vi.waitFor(() => expect(page.getByRole("button", { name: "Edit file" })).toBeVisible());
      await page.getByRole("button", { name: "Edit file" }).click();
      await vi.waitFor(() =>
        expect(document.querySelector("[data-large-line='2']")).not.toBeNull(),
      );
      (document.querySelector("[data-large-line='2']") as HTMLElement).click();
      await userEvent.keyboard("{Home}{Backspace}");
      await expect.element(page.getByRole("textbox", { name: "Edit line 1" })).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await vi.waitFor(() => expect(mocks.write).toHaveBeenCalled(), { timeout: 10_000 });
      const call = mocks.write.mock.calls.at(-1)![0];
      expect(call.patch.edits).toEqual([
        { offset: LINE.length - 1, deleteLength: 1, insertLength: 0 },
      ]);
    } finally {
      await mounted.unmount();
    }
  }, 40_000);

  it("colours the visible window of a large view", async () => {
    const text = bigText(Math.ceil((5.5 * 1024 * 1024) / LINE.length));
    await mockRead(text);
    const mounted = await render(e4dPreview("coloured.ts", AGENT));
    try {
      await vi.waitFor(
        () =>
          expect(
            document.querySelector("[data-large-line='1'] span[style*='color']"),
          ).not.toBeNull(),
        { timeout: 15_000 },
      );
      await expect
        .element(
          page.getByText("Large file: colours cover the lines on screen, and annotations are off."),
        )
        .toBeVisible();
      await page.getByRole("button", { name: "Got it" }).click();
      await expect.element(page.getByRole("button", { name: "Got it" })).not.toBeInTheDocument();
    } finally {
      await mounted.unmount();
    }
  }, 40_000);
});

import "../../index.css";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { mocks, preview } from "./FilePreview.edit.fixtures";

const SHIFT_JIS = Uint8Array.from([0x82, 0xb1, 0x82, 0xf1, 0x0a]);

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const inserted = (call: unknown[]) =>
  Uint8Array.from(atob((call[0] as { patch: { inserted: string } }).patch.inserted), (c) =>
    c.charCodeAt(0),
  );

describe("E4c editing in the file's own encoding", () => {
  beforeEach(async () => {
    mocks.write.mockReset().mockResolvedValue({ relativePath: "jp.txt" });
    mocks.read.mockReset().mockResolvedValue({
      contents: "こん\n",
      truncated: false,
      sizeBytes: SHIFT_JIS.length,
      sha256: await sha256(SHIFT_JIS),
      edit: { mode: "guarded", maxBytes: 256 * 1024 * 1024, patch: true },
      textFormat: { encoding: "shift_jis", bom: false, lineEnding: "lf", lossless: true },
    });
  });

  it("saves a Shift_JIS edit as a Shift_JIS patch", async () => {
    const mounted = await render(preview("jp.txt", "ssh:host=dev&transport=direct-ssh"));
    try {
      await vi.waitFor(() => expect(page.getByRole("button", { name: "Edit file" })).toBeVisible());
      await page.getByRole("button", { name: "Edit file" }).click();
      await page.getByRole("textbox", { name: "jp.txt" }).click();
      await userEvent.keyboard("{Control>}{Home}{/Control}{Meta>}{ArrowUp}{/Meta}{End}x");
      await vi.waitFor(() => expect(mocks.write).toHaveBeenCalled(), { timeout: 5000 });
      const call = mocks.write.mock.calls.at(-1)!;
      expect(call[0]).toMatchObject({ contents: "", expectedSha256: await sha256(SHIFT_JIS) });
      expect(Array.from(inserted(call))).toEqual([0x78]);
      expect(call[0].patch.edits).toEqual([{ offset: 4, deleteLength: 0, insertLength: 1 }]);
    } finally {
      await mounted.unmount();
    }
  });

  it("offers Save as UTF-8 for a character Shift_JIS can't hold", async () => {
    const mounted = await render(preview("jp.txt", "ssh:host=dev&transport=direct-ssh"));
    try {
      await vi.waitFor(() => expect(page.getByRole("button", { name: "Edit file" })).toBeVisible());
      await page.getByRole("button", { name: "Edit file" }).click();
      await page.getByRole("textbox", { name: "jp.txt" }).click();
      await userEvent.keyboard("{Control>}{Home}{/Control}{Meta>}{ArrowUp}{/Meta}{End}€");
      await vi.waitFor(
        () => expect(page.getByRole("button", { name: "Save as UTF-8" })).toBeVisible(),
        { timeout: 5000 },
      );
      expect(mocks.write).not.toHaveBeenCalled();
      await page.getByRole("button", { name: "Preview file" }).click();
      await page.getByRole("button", { name: "Save as UTF-8" }).click();
      await vi.waitFor(() => expect(mocks.write).toHaveBeenCalled(), { timeout: 5000 });
      const call = mocks.write.mock.calls.at(-1)!;
      // The whole text, now in UTF-8.
      expect(new TextDecoder().decode(inserted(call))).toContain("€");
    } finally {
      await mounted.unmount();
    }
  });
});

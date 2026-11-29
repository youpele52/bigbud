import "../../index.css";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { DIRECT_SSH, e4dPreview, mocks, resetE4dMocks } from "./FilePreview.e4d.fixtures";

const utf8 = (lossless = true, lineEnding = "lf") => ({
  contents: "hello\n",
  truncated: false,
  sizeBytes: 6,
  sha256: "a".repeat(64),
  edit: { mode: "guarded", maxBytes: 512 * 1024 },
  textFormat: { encoding: "utf-8", bom: false, lineEnding, lossless },
});

const statusButton = () => page.getByRole("button", { name: /^Encoding: / });

async function openFromContextMenu() {
  mocks.contextMenu.mockResolvedValue("reopen-with-encoding");
  await userEvent.click(page.getByText("hello"), { button: "right" });
}

describe("Files preview shows the encoding menu only when the file needs attention", () => {
  beforeEach(() => resetE4dMocks());

  for (const [where, target] of [
    ["local", undefined],
    ["remote", DIRECT_SSH],
  ] as const) {
    it(`shows no encoding status for a clean UTF-8 ${where} file`, async () => {
      mocks.read.mockResolvedValue(utf8());
      const mounted = await render(e4dPreview("a.txt", target));
      try {
        await expect.element(page.getByText("hello")).toBeVisible();
        await expect.element(page.getByText(/UTF-8|LF/)).not.toBeInTheDocument();
        await expect.element(statusButton()).not.toBeInTheDocument();
      } finally {
        await mounted.unmount();
      }
    });

    it(`shows only CRLF, as plain text, for a clean UTF-8 ${where} CRLF file`, async () => {
      mocks.read.mockResolvedValue(utf8(true, "crlf"));
      const mounted = await render(e4dPreview("a.txt", target));
      try {
        await expect.element(page.getByText("CRLF", { exact: true })).toBeVisible();
        expect(page.getByText("CRLF", { exact: true }).element().tagName).toBe("SPAN");
        await expect.element(page.getByText(/UTF-8/)).not.toBeInTheDocument();
        await expect.element(statusButton()).not.toBeInTheDocument();
      } finally {
        await mounted.unmount();
      }
    });
  }

  it("offers the menu for a lossy UTF-8 decode", async () => {
    mocks.read.mockResolvedValue(utf8(false));
    const mounted = await render(e4dPreview("lossy.txt"));
    try {
      await expect.element(statusButton()).toBeVisible();
    } finally {
      await mounted.unmount();
    }
  });

  it("reopens a clean file from the context menu, then keeps the menu to switch back", async () => {
    mocks.read.mockImplementation(async (input: { encoding?: string }) =>
      input.encoding === "windows-1252"
        ? { ...utf8(), textFormat: { encoding: "windows-1252", bom: false, lineEnding: "lf" } }
        : utf8(),
    );
    const mounted = await render(e4dPreview("a.txt", DIRECT_SSH));
    try {
      await openFromContextMenu();
      expect(mocks.contextMenu.mock.calls[0]![0]).toContainEqual({
        id: "reopen-with-encoding",
        label: "Reopen with encoding…",
      });
      await page.getByRole("menuitemradio", { name: "Western (Windows-1252)" }).click();
      await expect.element(statusButton()).toBeVisible();
      expect(mocks.read.mock.calls.at(-1)![0].encoding).toBe("windows-1252");
      await statusButton().click();
      await page.getByRole("menuitem", { name: "Detect automatically" }).click();
      await expect.element(statusButton()).not.toBeInTheDocument();
      expect(mocks.read.mock.calls.at(-1)![0].encoding).toBeUndefined();
    } finally {
      await mounted.unmount();
    }
  });

  it("hides Reopen with encoding from the context menu while the editor is open", async () => {
    mocks.read.mockResolvedValue(utf8());
    const mounted = await render(e4dPreview("a.txt"));
    try {
      await page.getByRole("button", { name: "Edit file" }).click();
      mocks.contextMenu.mockResolvedValue(null);
      await userEvent.click(page.getByText("a.txt").first(), { button: "right" });
      await vi.waitFor(() => expect(mocks.contextMenu).toHaveBeenCalled());
      expect(mocks.contextMenu.mock.calls[0]![0]).not.toContainEqual(
        expect.objectContaining({ id: "reopen-with-encoding" }),
      );
    } finally {
      await mounted.unmount();
    }
  });

  it("opens a clean file's choices at the click, focused, and Escape returns to the preview", async () => {
    mocks.read.mockResolvedValue(utf8());
    const mounted = await render(e4dPreview("a.txt"));
    try {
      await openFromContextMenu();
      const menu = page.getByRole("menu");
      await expect.element(menu).toBeVisible();
      await vi.waitFor(() => expect(menu.element().contains(document.activeElement)).toBe(true));
      const { x, y } = mocks.contextMenu.mock.calls[0]![1] as { x: number; y: number };
      const rect = menu.element().getBoundingClientRect();
      expect(Math.abs(rect.top - y)).toBeLessThan(40);
      expect(rect.left).toBeLessThanOrEqual(x + 1);
      await userEvent.keyboard("{Escape}");
      await expect.element(menu).not.toBeInTheDocument();
      await vi.waitFor(() =>
        expect(document.activeElement?.outerHTML.slice(0, 120)).toContain(
          "data-file-preview-search-focus",
        ),
      );
    } finally {
      await mounted.unmount();
    }
  });
});

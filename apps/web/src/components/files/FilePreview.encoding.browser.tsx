import "../../index.css";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { hash, mocks, preview } from "./FilePreview.edit.fixtures";

const readOnly = (reason: string, extra: Record<string, unknown> = {}) => ({
  mode: "readOnly",
  maxBytes: 0,
  reason,
  ...extra,
});

describe("Files preview shows the file's encoding and E4b read-only reasons", () => {
  beforeEach(() => {
    mocks.write.mockReset();
  });

  it("shows a decoded Shift_JIS file read only, with its encoding and line endings", async () => {
    mocks.read.mockReset().mockResolvedValue({
      contents: "こんにちは\n世界\n",
      truncated: false,
      sizeBytes: 16,
      sha256: hash,
      edit: readOnly("encodingNotSaveable"),
      textFormat: { encoding: "shift_jis", bom: false, lineEnding: "lf" },
    });
    const mounted = await render(preview("jp.txt", "ssh:host=dev&transport=agent"));
    try {
      await vi.waitFor(() => expect(page.getByText("Shift_JIS · LF")).toBeVisible());
      await expect.element(page.getByText("こんにちは")).toBeVisible();
      const badge = page.getByText("Read only");
      await expect
        .element(badge)
        .toHaveAttribute(
          "title",
          "This file's text can't be saved back in its own encoding byte for byte here, so it's read only.",
        );
      await expect.element(page.getByRole("button", { name: "Edit file" })).not.toBeInTheDocument();
    } finally {
      await mounted.unmount();
    }
  });

  it("notes the BOM and CRLF, without a menu, for an editable UTF-8 file", async () => {
    mocks.read.mockReset().mockResolvedValue({
      contents: "﻿a\r\nb",
      truncated: false,
      sizeBytes: 7,
      sha256: hash,
      edit: { mode: "guarded", maxBytes: 512 * 1024 },
      textFormat: { encoding: "utf-8", bom: true, lineEnding: "crlf" },
    });
    const mounted = await render(preview("bom.txt"));
    try {
      // Clean UTF-8 names only what is worth noticing: the BOM and the line endings.
      await vi.waitFor(() =>
        expect(page.getByText("UTF-8 with BOM · CRLF", { exact: true })).toBeVisible(),
      );
      expect(page.getByText("UTF-8 with BOM · CRLF", { exact: true }).element().tagName).toBe(
        "SPAN",
      );
      await expect.element(page.getByRole("button", { name: "Edit file" })).toBeVisible();
    } finally {
      await mounted.unmount();
    }
  });

  it("explains a binary file instead of showing empty text", async () => {
    mocks.read.mockReset().mockResolvedValue({
      contents: "",
      truncated: true,
      sizeBytes: 4096,
      edit: readOnly("binary"),
    });
    const mounted = await render(preview("image.dat", "ssh:host=dev&transport=direct-ssh"));
    try {
      await vi.waitFor(() =>
        expect(page.getByText("This is a binary file, so it isn't shown as text.")).toBeVisible(),
      );
    } finally {
      await mounted.unmount();
    }
  });

  it("names the read limit above a file shown only in part", async () => {
    mocks.read.mockReset().mockResolvedValue({
      contents: "first line\nsecond line\n",
      truncated: true,
      sizeBytes: 300 * 1024 * 1024,
      edit: readOnly("tooLarge", { limitBytes: 256 * 1024 * 1024 }),
      textFormat: { encoding: "utf-8", bom: false, lineEnding: "lf" },
    });
    const mounted = await render(preview("huge.log", "ssh:host=dev&transport=direct-ssh"));
    try {
      await vi.waitFor(() =>
        expect(
          page.getByText(
            "This file is larger than 256 MiB, the most that opens whole here. Only its start is shown, read only.",
          ),
        ).toBeVisible(),
      );
      await expect.element(page.getByText("second line")).toBeVisible();
    } finally {
      await mounted.unmount();
    }
  });

  it("says a full Direct SSH file over the save limit is too large to save", async () => {
    mocks.read.mockReset().mockResolvedValue({
      contents: "x".repeat(600 * 1024),
      truncated: false,
      sizeBytes: 600 * 1024,
      sha256: hash,
      edit: { mode: "guarded", maxBytes: 512 * 1024 },
      textFormat: { encoding: "utf-8", bom: false, lineEnding: "none" },
    });
    const mounted = await render(preview("big.txt", "ssh:host=dev&transport=direct-ssh"));
    try {
      await vi.waitFor(() =>
        expect(page.getByText("Read only")).toHaveAttribute(
          "title",
          "This file is larger than 512 KiB, the most that can be saved here, so it's read only.",
        ),
      );
    } finally {
      await mounted.unmount();
    }
  });

  it("renders a very large text through the bounded view without a node per line", async () => {
    const lines = 400_000;
    const contents = Array.from(
      { length: lines },
      (_, index) => `line ${index} ${"x".repeat(12)}`,
    ).join("\n");
    mocks.read.mockReset().mockResolvedValue({
      contents,
      truncated: false,
      sizeBytes: contents.length,
      sha256: hash,
      edit: { mode: "guarded", maxBytes: 512 * 1024 },
      textFormat: { encoding: "utf-8", bom: false, lineEnding: "lf" },
    });
    const started = performance.now();
    const mounted = await render(preview("big.log"));
    try {
      await vi.waitFor(() => expect(page.getByText("line 0 xxxxxxxxxxxx")).toBeVisible());
      const elapsed = performance.now() - started;
      const view = document.querySelector("[data-file-preview-large]")!;
      expect(view).not.toBeNull();
      expect(view.querySelectorAll(".flex").length).toBeLessThan(200);
      expect(elapsed).toBeLessThan(5_000);
      view.scrollTop = 200_000 * 20;
      view.dispatchEvent(new Event("scroll"));
      await vi.waitFor(() => expect(page.getByText("line 200000 xxxxxxxxxxxx")).toBeVisible());
    } finally {
      await mounted.unmount();
    }
  });
});

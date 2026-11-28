import { describe, expect, it } from "vitest";

import {
  fileEditReadOnlyCopy,
  fileEditReadOnlyReason,
  formatSizeLimit,
} from "./fileEditEligibility";
import { describeTextFormat } from "./FilePreview.textStatus";
import { countPreviewLines, selectPreviewLines } from "./FilePreview.logic";
import {
  clipLargeLine,
  isLargeFilePreview,
  LARGE_TEXT_LINE_MAX_CHARS,
  LARGE_TEXT_MAX_SCROLL_HEIGHT,
  largeTextScale,
  largeTextScrollTop,
  lineStarts,
} from "./FilePreview.largeText.logic";

describe("E4b read-only reasons", () => {
  it("names the read limit for a file above it", () => {
    const edit = {
      mode: "readOnly",
      maxBytes: 0,
      reason: "tooLarge",
      limitBytes: 256 * 1024 * 1024,
    } as const;
    expect(fileEditReadOnlyReason({ executionTargetId: "ssh:host=dev", edit })).toBe("tooLarge");
    expect(fileEditReadOnlyCopy("tooLarge", edit)).toBe(
      "This file is larger than 256 MiB, the most that opens whole here. Only its start is shown, read only.",
    );
  });

  it("derives 'too large to save' from a full file over the guarded limit", () => {
    const edit = { mode: "guarded", maxBytes: 512 * 1024 } as const;
    const input = { executionTargetId: "ssh:host=dev&transport=direct-ssh", edit };
    expect(fileEditReadOnlyReason({ ...input, sizeBytes: 512 * 1024 })).toBeNull();
    expect(fileEditReadOnlyReason({ ...input, sizeBytes: 512 * 1024 + 1 })).toBe("tooLargeToSave");
    expect(fileEditReadOnlyCopy("tooLargeToSave", edit)).toBe(
      "This file is larger than 512 KiB, the most that can be saved here for now, so it's read only.",
    );
  });

  it.each(["binary", "encodingNotSaveable", "encodingUnknown"] as const)(
    "keeps %s read only with its own copy",
    (reason) => {
      const edit = { mode: "readOnly", maxBytes: 0, reason } as const;
      expect(fileEditReadOnlyReason({ edit, sizeBytes: 3 })).toBe(reason);
      expect(fileEditReadOnlyCopy(reason, edit)).toMatch(/\.$/);
    },
  );

  it("formats whole-unit limits", () => {
    expect(formatSizeLimit(1024 ** 3)).toBe("1 GiB");
    expect(formatSizeLimit(400 * 1024 ** 2)).toBe("400 MiB");
    expect(formatSizeLimit(5)).toBe("5 bytes");
  });
});

describe("E4b text format status", () => {
  it("describes encoding, BOM and line endings", () => {
    expect(describeTextFormat({ encoding: "utf-8", bom: false, lineEnding: "lf" })).toBe(
      "UTF-8 · LF",
    );
    expect(describeTextFormat({ encoding: "utf-16le", bom: true, lineEnding: "crlf" })).toBe(
      "UTF-16 LE with BOM · CRLF",
    );
    expect(describeTextFormat({ encoding: "shift_jis", bom: false, lineEnding: "mixed" })).toBe(
      "Shift_JIS · Mixed line endings",
    );
    expect(describeTextFormat({ encoding: "koi8-r", bom: false, lineEnding: "none" })).toBe(
      "KOI8-R",
    );
  });
});

describe("bounded line helpers for large previews", () => {
  it("counts and selects lines without splitting the whole text", () => {
    const text = "one\ntwo\nthree\n";
    expect(countPreviewLines(text)).toBe(text.split("\n").length);
    for (const [start, end] of [
      [1, 1],
      [2, 3],
      [3, 9],
      [4, 4],
      [7, 8],
    ] as const) {
      expect(selectPreviewLines(text, start, end)).toBe(
        text
          .split("\n")
          .slice(start - 1, end)
          .join("\n"),
      );
    }
  });

  it("indexes line starts and flags previews above the old 5 MiB limit", () => {
    expect([...lineStarts("a\nbb\n\nc")]).toEqual([0, 2, 5, 6]);
    expect(isLargeFilePreview("x".repeat(5 * 1024 * 1024))).toBe(false);
    expect(isLargeFilePreview("x".repeat(5 * 1024 * 1024 + 1))).toBe(true);
  });
});

describe("large preview rows and scrolling (E4b review)", () => {
  it("cuts a row at the cap and counts what it left out", () => {
    const long = "x".repeat(LARGE_TEXT_LINE_MAX_CHARS + 10);
    expect(clipLargeLine(`ab\n${long}`, 3, 3 + long.length)).toEqual({
      text: "x".repeat(LARGE_TEXT_LINE_MAX_CHARS),
      hidden: 10,
    });
    expect(clipLargeLine("short line", 0, 5)).toEqual({ text: "short", hidden: 0 });
    // A surrogate pair straddling the cap stays whole on the hidden side.
    const emoji = `${"x".repeat(LARGE_TEXT_LINE_MAX_CHARS - 1)}😀tail`;
    expect(clipLargeLine(emoji, 0, emoji.length)).toEqual({
      text: "x".repeat(LARGE_TEXT_LINE_MAX_CHARS - 1),
      hidden: 6,
    });
  });

  it("maps a line to the scaled scroll position the large view renders it at", () => {
    const lines = 2_000_000; // 40M px of lines, past the 15M px cap.
    const view = 600;
    const { height, scale } = largeTextScale(lines, view);
    expect(height).toBe(LARGE_TEXT_MAX_SCROLL_HEIGHT);
    const top = largeTextScrollTop(1_500_000, lines, view)!;
    expect(top).toBeLessThanOrEqual(height - view);
    // The view shows line ⌊top × scale / 20⌋ first; the target sits mid-view.
    expect(Math.round((top * scale + view / 2) / 20)).toBe(1_500_000);
    expect(largeTextScrollTop(10, 100, view)).toBe(Math.max(0, 10 * 20 - view / 2));
  });

  it("explains a file that kept changing while it was read", () => {
    expect(fileEditReadOnlyCopy("fileChanging")).toBe(
      "This file kept changing while it was being read, so only its start is shown, read only. Reload to try again.",
    );
  });
});

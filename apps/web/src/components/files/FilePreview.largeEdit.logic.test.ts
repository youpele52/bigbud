import { describe, expect, it } from "vitest";

import { forgetStarts, lineBounds, replaceLines, startsFor } from "./FilePreview.largeEdit.logic";
import { lineStarts } from "./FilePreview.largeText.logic";

const text = "zero\none\r\ntwo\nthree";

describe("E4d large-file line edits", () => {
  it("replaces one line and shifts the later line starts without a rescan", () => {
    const starts = lineStarts(text);
    const next = replaceLines(text, starts, 1, 2, "ONE!\r");
    expect(next.contents).toBe("zero\nONE!\r\ntwo\nthree");
    expect(Array.from(next.starts)).toEqual(Array.from(lineStarts(next.contents)));
  });

  it("splits and joins lines", () => {
    const starts = lineStarts(text);
    const split = replaceLines(text, starts, 2, 3, "t\nw\no");
    expect(split.contents).toBe("zero\none\r\nt\nw\no\nthree");
    expect(Array.from(split.starts)).toEqual(Array.from(lineStarts(split.contents)));
    const joined = replaceLines(text, starts, 2, 4, "twothree");
    expect(joined.contents).toBe("zero\none\r\ntwothree");
    expect(Array.from(joined.starts)).toEqual(Array.from(lineStarts(joined.contents)));
    const last = lineBounds(joined.contents, joined.starts, joined.starts.length - 1);
    expect(joined.contents.slice(last.start, last.end)).toBe("twothree");
  });

  it("refuses an empty line range instead of corrupting the text", () => {
    expect(() => replaceLines(text, lineStarts(text), 2, 2, "x")).toThrow(RangeError);
  });

  it("caches starts per view and forgets a closed view", () => {
    const first = startsFor(text, "a");
    expect(startsFor(text, "a")).toBe(first);
    startsFor("other", "b");
    expect(startsFor(text, "a")).toBe(first);
    forgetStarts("a");
    expect(startsFor(text, "a")).not.toBe(first);
  });
});

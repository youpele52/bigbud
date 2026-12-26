import type { MarkdownFormatAction } from "@bigbud/contracts/server/ipc.desktopMarkdownFormatting.ts";
import { describe, expect, it } from "vitest";

import { formatMarkdownText } from "./formatting.logic";

/** `[` and `]` mark the selection. */
function format(marked: string, action: MarkdownFormatAction): string | null {
  const start = marked.indexOf("[");
  const end = marked.indexOf("]") - 1;
  const change = formatMarkdownText(marked.replace(/[[\]]/g, ""), start, end, action);
  if (!change) return null;
  const { text } = change;
  return `${text.slice(0, change.start)}[${text.slice(change.start, change.end)}]${text.slice(change.end)}`;
}

describe("formatMarkdownText", () => {
  it.each<[string, MarkdownFormatAction, string]>([
    ["a [word] b", "bold", "a **[word]** b"],
    ["a **[word]** b", "bold", "a [word] b"],
    ["a [**word**] b", "bold", "a [word] b"],
    ["a **[word]** b", "italic", "a ***[word]*** b"],
    ["a ***[word]*** b", "italic", "a **[word]** b"],
    ["a [word] b", "code", "a `[word]` b"],
    ["a [] b", "bold", "a **[]** b"],
    ["[- one\n- two]", "bold", "- **[one**\n- **two]**"],
    ["[**a** b **c**]", "bold", "**[a b c]**"],
    ["[`a` and `b`]", "code", "`[a and b]`"],
    ["[**a** b]", "bold", "**[a b]**"],
    ["[2 * 3]", "italic", "*[2 * 3]*"],
  ])("formats %j as %s", (before, action, after) => {
    expect(format(before, action)).toBe(after);
  });

  it("keeps markers off surrounding spaces", () => {
    expect(formatMarkdownText("a word b", 1, 7, "bold")?.text).toBe("a **word** b");
  });

  it.each(["bold", "italic", "code"] as const)("reverses %s", (action) => {
    for (const text of ["a\nb", "word ", " word", "- one\n- two", "a  b\n\nc", "*x* and y"]) {
      if (text.includes("*") && action !== "code") continue;
      const once = formatMarkdownText(text, 0, text.length, action)!;
      const twice = formatMarkdownText(once.text, once.start, once.end, action)!;
      expect(once.text).not.toBe(text);
      expect(twice.text).toBe(text);
    }
  });

  it("leaves markers that do not pair up alone", () => {
    expect(format("[  ]", "bold")).toBeNull();
    expect(format("**a [b] c**", "bold")).toBeNull();
    expect(format("[a** b]", "bold")).toBeNull();
  });

  it.each<[string, MarkdownFormatAction, string]>([
    ["o[]ne", "bullets", "- o[]ne"],
    ["- o[]ne", "bullets", "o[]ne"],
    ["[one\n\ntwo]", "numbers", "1. [one\n\n2. two]"],
    ["- o[]ne", "numbers", "1. o[]ne"],
    ["[- a\n  - b\n  - c\n- d]", "numbers", "1. [a\n   1. b\n   2. c\n2. d]"],
    ["[a\n b\nc]", "numbers", "1. [a\n 2. b\n3. c]"],
    ["- a[]\n  - b\n\n    text\n- c", "numbers", "1. a[]\n   - b\n\n     text\n- c"],
    ["a[]\n  b", "numbers", "1. a[]\n  b"],
    ["o[]ne", "heading-3", "### o[]ne"],
    ["# o[]ne", "heading-3", "### o[]ne"],
    ["### o[]ne", "heading-3", "o[]ne"],
    ["[]", "heading-1", "# []"],
    ["[]\nnext", "heading-1", "# []\nnext"],
    ["[one\n]two", "bullets", "- [one\n]two"],
  ])("changes the lines of %j with %s", (before, action, after) => {
    expect(format(before, action)).toBe(after);
  });

  it("reverses inline formatting beside an unpaired marker", () => {
    expect(format("use *.ts [word]", "italic")).toBe("use *.ts *[word]*");
    expect(format("use *.ts *[word]*", "italic")).toBe("use *.ts [word]");
  });

  it.each([
    ["> q", "> **q**"],
    ["- [ ] a", "- [ ] **a**"],
    ["> - [x] a", "> - [x] **a**"],
  ])("keeps the quote and checklist markers of %j", (text, expected) => {
    expect(formatMarkdownText(text, 0, text.length, "bold")?.text).toBe(expected);
  });

  it("puts line markers inside a quote", () => {
    expect(format("> o[]ne", "bullets")).toBe("> - o[]ne");
    expect(format("> - o[]ne", "bullets")).toBe("> o[]ne");
  });
});

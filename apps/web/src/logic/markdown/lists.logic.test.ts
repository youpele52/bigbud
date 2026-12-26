import { describe, expect, it } from "vitest";

import { continueMarkdownList } from "./lists.logic";

/** `|` marks the cursor. */
function press(marked: string): string | null {
  const cursor = marked.indexOf("|");
  const change = continueMarkdownList(marked.replace("|", ""), cursor);
  return change && `${change.text.slice(0, change.start)}|${change.text.slice(change.start)}`;
}

describe("continueMarkdownList", () => {
  it.each([
    ["1. ssss|", "1. ssss\n2. |"],
    ["9) nine|", "9) nine\n10) |"],
    ["- dot|", "- dot\n- |"],
    ["* star|", "* star\n* |"],
    ["  - nested|", "  - nested\n  - |"],
    ["- [x] done|", "- [x] done\n- [ ] |"],
    ["1. one| two", "1. one\n2. | two"],
    ["1. see @src/a.ts|", "1. see @src/a.ts\n2. |"],
  ])("continues %j", (before, after) => {
    expect(press(before)).toBe(after);
  });

  it.each([
    ["1. one\n2. |", "1. one\n|"],
    ["- |", "|"],
    ["- one\n- |\nafter", "- one\n|\nafter"],
  ])("ends the list at the empty item in %j", (before, after) => {
    expect(press(before)).toBe(after);
  });

  it("renumbers following items, past nested ones", () => {
    expect(press("1. a|\n\n2. b\n   - x\n3. c\n\ntext\n4. other")).toBe(
      "1. a\n2. |\n\n3. b\n   - x\n4. c\n\ntext\n4. other",
    );
  });

  it("leaves numbers that were not counting up", () => {
    expect(press("1. a|\n1. b\n1. c")).toBe("1. a\n2. |\n1. b\n1. c");
  });

  it.each([
    "plain|",
    "|- before the marker",
    "-no space|",
    "1.5 is a number|",
    "```\n- code|",
    "- ```\n  - code|",
    "- ```sh|",
    "> ```\n> - code|\n> ```",
    "|",
  ])("leaves the line break alone in %j", (text) => {
    expect(press(text)).toBeNull();
  });

  it("works again after a closed code block", () => {
    expect(press("```\ncode\n```\n- a|")).toBe("```\ncode\n```\n- a\n- |");
    expect(press("```x```\n- a|")).toBe("```x```\n- a\n- |");
    expect(press("1. ```sh\n   npm i\n   ```\n2. next|")).toBe(
      "1. ```sh\n   npm i\n   ```\n2. next\n3. |",
    );
  });
});

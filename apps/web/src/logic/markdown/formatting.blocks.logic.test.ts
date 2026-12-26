import type { MarkdownFormatAction } from "@bigbud/contracts/server/ipc.desktopMarkdownFormatting.ts";
import { describe, expect, it } from "vitest";

import { describeSelectedTasks } from "./formatting.blocks.logic";
import { formatMarkdownText } from "./formatting.logic";

/** `«` and `»` mark the selection. */
function format(marked: string, action: MarkdownFormatAction): string | null {
  const start = marked.indexOf("«");
  const end = marked.indexOf("»") - 1;
  const change = formatMarkdownText(marked.replace(/[«»]/g, ""), start, end, action);
  if (!change) return null;
  const { text } = change;
  return `${text.slice(0, change.start)}«${text.slice(change.start, change.end)}»${text.slice(change.end)}`;
}

describe("Markdown document formatting", () => {
  it.each<[string, MarkdownFormatAction, string]>([
    ["a «word» b", "strikethrough", "a ~~«word»~~ b"],
    ["a ~~«word»~~ b", "strikethrough", "a «word» b"],
    ["o«»ne", "tasks", "- [ ] o«»ne"],
    ["«- one\n1. two\n- [x] three»", "tasks", "- [ ] «one\n- [ ] two\n- [x] three»"],
    ["- [x] o«»ne", "tasks", "o«»ne"],
    ["- [x] o«»ne", "bullets", "- o«»ne"],
    ["«- [ ] a\n  - [x] b»", "numbers", "1. «a\n   1. b»"],
    ["«- [ ] a\n- [x] b»", "toggle-tasks-done", "«- [x] a\n- [x] b»"],
    ["«- [x] a\n- [X] b»", "toggle-tasks-done", "«- [ ] a\n- [ ] b»"],
    ["«one\n\ntwo»", "quote", "> «one\n>\n> two»"],
    ["> «one\n>\n> two»", "quote", "«one\n\ntwo»"],
    ["«»", "quote", "> «»"],
  ])("changes %j with %s", (before, action, after) => {
    expect(format(before, action)).toBe(after);
  });

  it.each<[string, string]>([
    ["o«»ne", "```\no«»ne\n```"],
    ["«»", "```\n«»\n```"],
    ["- a\n  «b\n  c»", "- a\n  ```\n  «b\n  c»\n  ```"],
    ["«a ``` b»", "````\n«a ``` b»\n````"],
  ])("wraps %j in a code block and back", (before, after) => {
    expect(format(before, "code-block")).toBe(after);
    expect(format(after, "code-block")).toBe(before);
  });

  it("unwraps a block that opens on a list item's line or never closes", () => {
    expect(format("- ```\n  a«»\n  ```", "code-block")).toBe("-   a«»");
    expect(format("```ts\na«»", "code-block")).toBe("a«»");
    expect(format("```text«»", "code-block")).toBe("text«»");
  });

  it("keeps existing blocks whole", () => {
    expect(format("«```\na\n```\n»b", "code-block")).toBe("«a\n»b");
    expect(format("```\na\n«b\n```\nc»\nd", "code-block")).toBe(
      "````\n```\na\n«b\n```\nc»\n````\nd",
    );
  });

  it.each<[string, string]>([
    ["«»", "---\n«»"],
    ["text«»", "text\n\n---\n«»"],
    ["te«»xt\nmore", "text\n\n---\n«»\nmore"],
    ["text\n«»\nmore", "text\n\n---\n«»\nmore"],
    ["text\n\n«»\n\nmore", "text\n\n---\n«»\nmore"],
    ["```\nco«»de\n```", "```\ncode\n```\n\n---\n«»"],
    ["«one\n»two\nthree", "one\n\n---\n«»\ntwo\nthree"],
  ])("puts a line below %j without making a heading", (before, after) => {
    expect(format(before, "rule")).toBe(after);
  });

  it("inserts a starter table with its first header selected", () => {
    expect(format("intro«»\nnext", "table")).toBe(
      "intro\n\n| «Column 1» | Column 2 |\n| --- | --- |\n|  |  |\n|  |  |\n\nnext",
    );
  });

  it.each<[string, MarkdownFormatAction, string | null]>([
    ["see «docs »now", "link", "see [docs](«https://») now"],
    ["«»", "link", "[link text](«https://»)"],
    ["«https://a.com/b»", "link", "[«link text»](https://a.com/b)"],
    ["«https://a.com/b_(c)»", "link", "[«link text»](<https://a.com/b_(c)>)"],
    ["«logo»", "image", "![logo](«https://»)"],
    ["«- item»", "link", "- [item](«https://»)"],
    ["«## Title»", "link", "## [Title](«https://»)"],
    ["«»- [ ] ", "image", "- [ ] ![image description](«https://»)"],
    ["«[a](b)»", "link", null],
    ["«a\nb»", "link", null],
  ])("turns %j into a %s", (before, action, after) => {
    expect(format(before, action)).toBe(after);
  });

  it.each(["*a ", "` `` ", "](", "<", "_a "])("clears a long line of %j quickly", (part) => {
    const text = part.repeat(60_000);
    const startedAt = performance.now();
    formatMarkdownText(text, 0, text.length, "clear");
    expect(performance.now() - startedAt).toBeLessThan(1_000);
  });

  it("wraps text with a very large number of backticks", () => {
    const text = "` ".repeat(130_000);
    expect(formatMarkdownText(text, 0, text.length, "code-block")?.text).toContain("```\n` `");
  });

  it("describes what ticking would do", () => {
    expect(describeSelectedTasks("- [ ] a\n- [x] b", 0, 15)).toBe("tick");
    expect(describeSelectedTasks("> 1. [x] a", 0, 0)).toBe("untick");
    expect(describeSelectedTasks("- a", 0, 3)).toBeNull();
  });

  it.each<[string, string | null]>([
    ["## **a** `b` ~~c~~ __d__ «»_e_", "a b c d «»e"],
    ["«> - [x] ***both***»", "«both»"],
    ["**one** and *t«w»o*", "**one** and t«w»o"],
    ["**a *b* «c»**", "a *b* «c»"],
    ["«`a*b*c` *d*»", "«a*b*c d»"],
    ["«snake_case_name 2 * 3 * 4 \\*x\\*»", null],
    ["«[a_b_](x_y_z) https://a.com/_b_»", null],
    ["«# a\n```\n# b\n```\n- c»", "«a\n```\n# b\n```\nc»"],
    ["- a «*b*» c", "- a «b» c"],
    ["«* * *»", null],
    ["«5*(2+3)*4»", null],
    ["«a*)*.b»", null],
    ["«**(a)** *`b`*, _c_.»", "«(a) b, c.»"],
    ["«\\`a\\` b»", null],
    ["«*a **b** c*»", "«a b c»"],
  ])("clears formatting from %j", (before, after) => {
    expect(format(before, "clear")).toBe(after);
  });
});

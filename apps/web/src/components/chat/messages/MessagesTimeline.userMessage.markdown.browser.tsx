import "../../../index.css";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { USER_MESSAGE_MARKDOWN_MAX_CHARS } from "../../../constants/userMessageMarkdown";
import type { ParsedTerminalContextEntry } from "~/lib/terminalContext";
import * as tokens from "./MessagesTimeline.userMessage.markdown.tokens";
import { UserMessageBody } from "./MessagesTimeline.userMessage";

const openFile = vi.hoisted(() => vi.fn());
vi.mock("../common/chatFileTargets", () => ({
  openChatFileTarget: openFile,
  openDiscoveredSourcePath: openFile,
}));

vi.mock("./MessagesTimeline.userMessage.markdown.tokens", { spy: true });

beforeEach(() => openFile.mockClear());
afterEach(() => {
  document.body.innerHTML = "";
});

async function renderBody(text: string, terminalContexts: ParsedTerminalContextEntry[] = []) {
  await render(<UserMessageBody text={text} cwd="/project" terminalContexts={terminalContexts} />);
  return document.querySelector<HTMLElement>("[data-chat-cite-content]")!;
}

it("renders inline formatting, headings, lists and fenced code", async () => {
  const body = await renderBody(
    "# Plan\n\nUse `things like this`, **bold** and *italics*\n\n1. one\n2. two\n\n- dot\n\n```ts\nconst a = 1;\n```",
  );
  expect(body.querySelector("h1")?.textContent).toBe("Plan");
  expect(body.querySelector("p code")?.textContent).toBe("things like this");
  expect(body.querySelector("strong")?.textContent).toBe("bold");
  expect(body.querySelector("em")?.textContent).toBe("italics");
  expect(body.querySelectorAll("ol > li")).toHaveLength(2);
  expect(body.querySelectorAll("ul > li")).toHaveLength(1);
  await vi.waitFor(() => expect(body.querySelector("pre")?.textContent).toContain("const a = 1;"));
});

it.each([
  "first\nsecond",
  "two  spaces",
  "trailing  \nspaces",
  "Error: boom\n    at foo (a.ts:1)\n    at bar (b.ts:2)",
  "<div>hello</div>",
  "<script>\nalert(1)\n</script>",
  "C:\\.config\\_tmp and \\d+\\.\\d*",
  "&amp; stays",
  "[error]: something broke",
  "see note[^1]\n[^1]: detail",
  "edit __init__ and __name__.py",
  "Title\n===",
  "Author: Bob <bob@x.com>",
  "see <https://example.com/a>",
  "def f():\n    x = 1\n\n    y = 2",
  "  slightly indented",
  "if x:\n    __init__()",
  "Error: x\n    https://x.com/a.js:1",
  "#",
  ">",
])("keeps literal text %j", async (text) => {
  const body = await renderBody(text);
  expect(body.innerText.replace(/[ \t]+$/gm, "")).toBe(text.replace(/[ \t]+$/gm, ""));
  expect(body.querySelector("strong, h1, h2, script, img")).toBeNull();
});

it("never loads remote images", async () => {
  const body = await renderBody("![alt](https://example.com/a.png)");
  expect(body.querySelector("img")).toBeNull();
});

it("keeps chips inside formatting and lists", async () => {
  await renderBody("**open @src/__init__.py**\n\n- @src/main.ts now");
  await expect.element(page.getByText("__init__.py", { exact: true })).toBeVisible();
  await page.getByText("main.ts", { exact: true }).dblClick();
  expect(openFile).toHaveBeenCalledOnce();
  expect(openFile.mock.calls[0]?.[0]).toBe("/project/src/main.ts");
});

it("shows mentions literally inside code", async () => {
  const body = await renderBody("run `cat @src/main.ts` then\n\n```\ncat @src/main.ts\n```");
  expect(body.querySelector("p code")?.textContent).toBe("cat @src/main.ts");
  await vi.waitFor(() =>
    expect(body.querySelector("pre")?.textContent).toContain("cat @src/main.ts"),
  );
});

it("puts detached terminal chips before the text", async () => {
  const context = { header: "Terminal 1 lines 1-5", body: "output" };
  const body = await renderBody("why does **this** fail", [context]);
  expect(body.textContent).toContain("Terminal 1 lines 1-5");
  expect(body.textContent?.indexOf("Terminal 1")).toBeLessThan(body.textContent!.indexOf("why"));
  expect(body.querySelector("strong")?.textContent).toBe("this");
});

it("shows only the terminal chip when there is no text", async () => {
  const body = await renderBody("", [{ header: "Terminal 1 lines 1-5", body: "output" }]);
  expect(body.textContent).toContain("Terminal 1 lines 1-5");
});

it("does not add blank lines around nested lists", async () => {
  const body = await renderBody("- a\n  - b\n- c");
  const lineHeight = Number.parseFloat(getComputedStyle(body.querySelector("li")!).lineHeight);
  expect(body.getBoundingClientRect().height).toBeLessThan(lineHeight * 5);
});

it.each(["- > q", "- a\n  > q\n  >\n  > r", "- # Title\n  body", "- a\n\n  ---\n\n  b"])(
  "does not add blank lines inside the list item %j",
  async (text) => {
    const item = (await renderBody(text)).querySelector<HTMLElement>("li")!;
    const texts = document.createNodeIterator(item, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) expect(texts.referenceNode.textContent?.trim()).toBeTruthy();
  },
);

it("keeps plain paragraphs the same height as their source lines", async () => {
  const body = await renderBody("one\n\ntwo\nthree");
  const lineHeight = Number.parseFloat(getComputedStyle(body.querySelector("p")!).lineHeight);
  expect(Math.abs(body.getBoundingClientRect().height - lineHeight * 4)).toBeLessThan(2);
});

it("leaves very long messages as plain text", async () => {
  const body = await renderBody(`**bold** ${"x".repeat(USER_MESSAGE_MARKDOWN_MAX_CHARS)}`);
  expect(body.querySelector("strong")).toBeNull();
  expect(body.textContent?.startsWith("**bold**")).toBe(true);
});

it("keeps extra indentation and line breaks inside lists, quotes and inline code", async () => {
  const body = await renderBody("- a\n      at foo\n\n> b\n>     at bar\n\n`x\ny`");
  expect(body.querySelector("li")?.textContent).toBe("a\n    at foo");
  expect(body.querySelector("blockquote p")?.textContent).toBe("b\n    at bar");
  expect(body.querySelector("code")?.textContent).toBe("x\ny");
});

it("keeps chips in indented text", async () => {
  await renderBody("look:\n\n    @src/main.ts now");
  await expect.element(page.getByText("main.ts", { exact: true })).toBeVisible();
});

it("points links at the typed path", async () => {
  const body = await renderBody("[see]( @src/a.ts )");
  expect(body.querySelector("a")?.getAttribute("href")).toBe("@src/a.ts");
});

it("does not parse or remount an unchanged message when its row renders again", async () => {
  const text = "open @src/main.ts and `code`";
  const parse = vi.spyOn(tokens, "maskUserMessageTokens");
  const element = () => (
    <UserMessageBody
      text={text}
      cwd="/project"
      terminalContexts={[{ header: "Terminal 1 lines 1-5", body: "output" }]}
    />
  );
  const view = await render(element());
  const before = parse.mock.calls.length;
  const code = document.querySelector("code");
  await view.rerender(element());
  expect(before).toBeGreaterThan(0);
  expect(parse.mock.calls.length).toBe(before);
  expect(document.querySelector("code")).toBe(code);
});

it("falls back to plain text when Markdown is nested too deeply to render", async () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  const text = `${">".repeat(15_000)} hi`;
  const body = await renderBody(text);
  expect(body.textContent).toBe(text);
  quiet.mockRestore();
});

it.each([
  ["`c`", "c"],
  ["**c**", "c"],
  ["*c*", "c"],
  ["~~c~~", "c"],
])("keeps indentation before a line starting with %s", async (markup, shown) => {
  const body = await renderBody(`a\n    ${markup}\n\n- b\n      ${markup}`);
  expect(body.querySelector("p")?.textContent).toBe(`a\n    ${shown}`);
  expect(body.querySelector("li")?.textContent).toBe(`b\n    ${shown}`);
});

it("keeps indentation after a line that ends in two spaces", async () => {
  const body = await renderBody("**b**  \n    c");
  expect(body.querySelector("p")?.textContent).toBe("b\n    c");
});

it("keeps tab indentation inside lists", async () => {
  const body = await renderBody("- a\n\t\tb");
  expect(body.querySelector("li")?.textContent).toBe("a\n  \tb");
});

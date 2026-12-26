import "../../index.css";

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { stubMarkdownFormattingBridge } from "../../lib/markdownEditors.browser-helpers";
import { hash, mocks, preview } from "./FilePreview.edit.fixtures";

let menu: ReturnType<typeof stubMarkdownFormattingBridge>;

beforeEach(() => {
  menu = stubMarkdownFormattingBridge();
  mocks.write.mockReset().mockResolvedValue({ relativePath: "saved" });
});
afterEach(() => vi.unstubAllGlobals());

async function edit(relativePath: string, contents: string) {
  mocks.read.mockReset().mockResolvedValue({
    contents,
    truncated: false,
    sizeBytes: contents.length,
    sha256: hash,
  });
  await render(preview(relativePath));
  await page.getByRole("button", { name: "Edit file" }).click();
  const textbox = page.getByRole("textbox", { name: relativePath });
  await textbox.click();
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
  return textbox.element();
}

async function expectSaved(contents: string) {
  await vi.waitFor(() => expect(mocks.write.mock.lastCall?.[0].contents).toBe(contents), {
    timeout: 5000,
  });
}

it("formats a Markdown file and undoes it in one step", async () => {
  const editor = await edit("format.md", "one\ntwo");
  expect(menu.rightClick(editor)?.document).toEqual({ taskToggle: null, canAnnotate: false });
  menu.choose("tasks");
  await expectSaved("- [ ] one\n- [ ] two");
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await expectSaved("one\ntwo");
});

it("keeps the byte order mark and line endings", async () => {
  const editor = await edit("windows.md", "\uFEFFone\r\ntwo\r\n");
  await userEvent.keyboard("{ArrowLeft}");
  menu.rightClick(editor);
  menu.choose("heading-1");
  await expectSaved("\uFEFF# one\r\ntwo\r\n");
  menu.rightClick(editor);
  menu.choose("rule");
  await expectSaved("\uFEFF# one\r\n\r\n---\r\n\r\ntwo\r\n");
});

it("continues a list on Enter", async () => {
  await edit("list.md", "1. one\r\n2. two");
  await userEvent.keyboard("{ArrowLeft}{End}{Enter}new");
  await expectSaved("1. one\r\n2. new\r\n3. two");
});

it("leaves other files alone", async () => {
  const editor = await edit("list.txt", "- one");
  expect(menu.rightClick(editor)).toBeNull();
  await userEvent.keyboard("{ArrowRight}{Enter}x");
  await expectSaved("- one\nx");
});

it("undoes an action without the text typed around it", async () => {
  const editor = await edit("undo.md", "x");
  await userEvent.keyboard("{Backspace}hello ");
  menu.rightClick(editor);
  menu.choose("link");
  await expectSaved("hello [link text](https://)");
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await expectSaved("hello ");
  menu.rightClick(editor);
  menu.choose("heading-1");
  await userEvent.keyboard("{End}more");
  await expectSaved("# hello more");
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await expectSaved("# hello ");
});

it("leaves mixed line endings as they were", async () => {
  const editor = await edit("mixed.md", "a\r\nb\nc\r\n");
  menu.rightClick(editor);
  menu.choose("bullets");
  await expectSaved("- a\r\n- b\n- c\r\n");
});

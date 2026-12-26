import "../../index.css";

import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { stubMarkdownFormattingBridge } from "../../lib/markdownEditors.browser-helpers";
import { MarkdownTextarea } from "./MarkdownTextarea";

let menu: ReturnType<typeof stubMarkdownFormattingBridge>;
let latest = "";

beforeEach(() => {
  menu = stubMarkdownFormattingBridge();
});
afterEach(() => vi.unstubAllGlobals());

function Harness(props: { initial: string; onAnnotate?: () => void }) {
  const [value, setValue] = useState(props.initial);
  latest = value;
  return (
    <MarkdownTextarea
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onAnnotate={props.onAnnotate}
    />
  );
}

async function mount(initial: string, onAnnotate?: () => void) {
  const view = await render(<Harness initial={initial} {...(onAnnotate ? { onAnnotate } : {})} />);
  const textarea = page.getByRole("textbox").element() as HTMLTextAreaElement;
  textarea.focus();
  return { view, textarea };
}

it("formats the selection, updates the state and undoes in one step", async () => {
  const { textarea } = await mount("one\ntwo words");
  textarea.setSelectionRange(4, 7);
  expect(menu.rightClick(textarea)).toEqual({
    disabled: ["clear"],
    document: { taskToggle: null, canAnnotate: false },
  });
  menu.choose("bold");
  await vi.waitFor(() => expect(latest).toBe("one\n**two** words"));
  expect(textarea.value.slice(textarea.selectionStart, textarea.selectionEnd)).toBe("two");
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await vi.waitFor(() => expect(latest).toBe("one\ntwo words"));
});

it("removes text and undoes it", async () => {
  const { textarea } = await mount("- one\nend");
  textarea.setSelectionRange(3, 3);
  menu.rightClick(textarea);
  menu.choose("bullets");
  await vi.waitFor(() => expect(latest).toBe("one\nend"));
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await vi.waitFor(() => expect(latest).toBe("- one\nend"));
});

it("continues and ends lists on Enter, and leaves Shift+Enter alone", async () => {
  const { textarea } = await mount("1. one");
  textarea.setSelectionRange(6, 6);
  await userEvent.keyboard("{Enter}two");
  expect(latest).toBe("1. one\n2. two");
  await userEvent.keyboard("{Enter}{Enter}end");
  expect(latest).toBe("1. one\n2. two\nend");
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}- a{Shift>}{Enter}{/Shift}b");
  expect(latest).toBe("1. one\n2. two\nend\n- a\nb");
});

it("formats what was clicked, unless the text changed meanwhile", async () => {
  const { textarea } = await mount("one two");
  textarea.setSelectionRange(0, 3);
  menu.rightClick(textarea);
  textarea.setSelectionRange(7, 7);
  menu.choose("italic");
  await vi.waitFor(() => expect(latest).toBe("*one* two"));

  menu.rightClick(textarea);
  await userEvent.keyboard("x");
  const typed = latest;
  menu.choose("quote");
  expect(textarea.value).toBe(typed);
});

it("offers annotating only for a selection", async () => {
  const onAnnotate = vi.fn();
  const { textarea } = await mount("one two", onAnnotate);
  textarea.setSelectionRange(0, 0);
  expect(menu.rightClick(textarea)?.document?.canAnnotate).toBe(false);
  textarea.setSelectionRange(0, 3);
  expect(menu.rightClick(textarea)?.document?.canAnnotate).toBe(true);
  menu.choose("annotate");
  expect(onAnnotate).toHaveBeenCalledWith({ text: "one two", start: 0, end: 3 });
  expect(latest).toBe("one two");
});

it("ignores right-clicks elsewhere and unregisters when closed", async () => {
  const { view } = await mount("one");
  expect(menu.rightClick(document.body)).toBeNull();
  await view.unmount();
  expect(menu.editors.size).toBe(0);
});

it.each([
  'a <b> &amp; & "c"\n\n  two  spaces \n\ttab\n',
  "\n\nafter blank lines\n\n\n",
  "<img src=x>\n<!-- note -->",
])("keeps every character of %j", async (text) => {
  const { textarea } = await mount(text);
  textarea.select();
  menu.rightClick(textarea);
  menu.choose("quote");
  const quoted = text.endsWith("\n") ? `${text.slice(0, -1).replace(/^/gm, "> ")}\n` : null;
  const expected = (quoted ?? text.replace(/^/gm, "> ")).replace(/^> $/gm, ">");
  await vi.waitFor(() => expect(latest).toBe(expected));
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await vi.waitFor(() => expect(latest).toBe(text));
});

it("formats a long note without freezing", async () => {
  const text = Array.from({ length: 6_000 }, (_, index) => `line ${index} with some words`).join(
    "\n",
  );
  const { textarea } = await mount(text);
  textarea.select();
  const startedAt = performance.now();
  menu.rightClick(textarea);
  menu.choose("bullets");
  await vi.waitFor(() => expect(latest).toBe(text.replace(/^/gm, "- ")));
  expect(performance.now() - startedAt).toBeLessThan(2_000);
});

it("keeps earlier typing when the browser refuses to insert HTML", async () => {
  const execCommand = document.execCommand.bind(document);
  const refusing = vi
    .spyOn(document, "execCommand")
    .mockImplementation(
      (command, ui, value) => command !== "insertHTML" && execCommand(command, ui, value),
    );
  try {
    await mount("");
    await userEvent.keyboard("- one two{Enter}three");
    expect(latest).toBe("- one two\n- three");
  } finally {
    refusing.mockRestore();
  }
});

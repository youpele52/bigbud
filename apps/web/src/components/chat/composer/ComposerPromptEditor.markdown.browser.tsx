import "../../../index.css";

import type {
  MarkdownFormatAction,
  DesktopMarkdownFormattingBridge,
} from "@bigbud/contracts/server/ipc.desktopMarkdownFormatting.ts";
import { useState } from "react";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { ComposerPromptEditor } from "./ComposerPromptEditor";

type Bridge = NonNullable<DesktopMarkdownFormattingBridge["markdownFormatting"]>;
const composers = new Set<Parameters<Bridge["register"]>[0]>();
let latest = "";

beforeEach(() => {
  composers.clear();
  vi.stubGlobal("desktopBridge", {
    markdownFormatting: {
      register: (composer: Parameters<Bridge["register"]>[0]) => {
        composers.add(composer);
        return () => composers.delete(composer);
      },
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function Harness({ initial, onEnter }: { initial: string; onEnter: () => boolean }) {
  const [draft, setDraft] = useState({ value: initial, cursor: initial.length });
  latest = draft.value;
  return (
    <ComposerPromptEditor
      value={draft.value}
      cursor={draft.cursor}
      terminalContexts={[]}
      disabled={false}
      placeholder="Write a message"
      onRemoveTerminalContext={vi.fn()}
      onChange={(value, cursor) => setDraft({ value, cursor })}
      onCommandKeyDown={(key, event) => key === "Enter" && !event.shiftKey && onEnter()}
      onPaste={vi.fn()}
    />
  );
}

async function mountComposer(initial = "") {
  const onEnter = vi.fn(() => true);
  const view = await render(<Harness initial={initial} onEnter={onEnter} />);
  const editor = page.getByTestId("composer-editor");
  await editor.click();
  return { editor, onEnter, view };
}

const rightClick = (element: Element) =>
  element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
const target = () => [...composers].map((composer) => composer.getTarget()).find(Boolean) ?? null;
const apply = (action: MarkdownFormatAction) => {
  for (const composer of composers) composer.apply(action);
};

it("numbers the next line, then ends the list on an empty item", async () => {
  await mountComposer();
  await userEvent.keyboard("1. ssss{Shift>}{Enter}{/Shift}next");
  await vi.waitFor(() => expect(latest).toBe("1. ssss\n2. next"));
  await userEvent.keyboard("{Shift>}{Enter}{Enter}{/Shift}done");
  await vi.waitFor(() => expect(latest).toBe("1. ssss\n2. next\ndone"));
});

it("still sends on Enter and breaks lines normally outside lists", async () => {
  const { onEnter } = await mountComposer();
  await userEvent.keyboard("plain{Shift>}{Enter}{/Shift}text");
  await vi.waitFor(() => expect(latest).toBe("plain\ntext"));
  await userEvent.keyboard("{Enter}");
  expect(onEnter).toHaveBeenCalledOnce();
  expect(latest).toBe("plain\ntext");
});

it("undoes a continued item in one step and keeps chips", async () => {
  const { editor } = await mountComposer("- see @src/main.ts now");
  await userEvent.keyboard("{End}{Shift>}{Enter}{/Shift}");
  await vi.waitFor(() => expect(latest).toBe("- see @src/main.ts now\n- "));
  await expect.element(editor.getByText("main.ts", { exact: true })).toBeVisible();
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await vi.waitFor(() => expect(latest).toBe("- see @src/main.ts now"));
});

it("formats the selection from the desktop menu and undoes it in one step", async () => {
  const { editor } = await mountComposer("word");
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
  rightClick(editor.element());
  expect(target()).toEqual({ disabled: [] });
  apply("bold");
  await vi.waitFor(() => expect(latest).toBe("**word**"));
  rightClick(editor.element());
  expect(target()).toEqual({ disabled: [] });
  apply("heading-2");
  await vi.waitFor(() => expect(latest).toBe("## **word**"));
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await vi.waitFor(() => expect(latest).toBe("**word**"));
});

it("formats the clicked selection even if it moved while the menu was open", async () => {
  const { editor } = await mountComposer("word");
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
  rightClick(editor.element());
  target();
  await userEvent.keyboard("{ArrowRight}");
  apply("bold");
  await vi.waitFor(() => expect(latest).toBe("**word**"));
});

it("ignores the menu when the right-click was elsewhere", async () => {
  await mountComposer("word");
  rightClick(document.body);
  expect(target()).toBeNull();
  apply("bold");
  expect(latest).toBe("word");
});

it("offers no inline formatting for a selected chip", async () => {
  const { editor } = await mountComposer("@src/main.ts now");
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
  rightClick(editor.element());
  expect(target()).toEqual({ disabled: ["bold", "italic", "code"] });
  apply("bullets");
  await vi.waitFor(() => expect(latest).toBe("- @src/main.ts now"));
});

it("unregisters when the composer closes", async () => {
  const { view } = await mountComposer();
  expect(composers.size).toBe(1);
  await view.unmount();
  expect(composers.size).toBe(0);
});

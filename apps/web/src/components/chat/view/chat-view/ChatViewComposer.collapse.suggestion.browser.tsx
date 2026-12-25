import "../../../../index.css";

import { type CSSProperties, useState } from "react";
import { page, userEvent } from "vitest/browser";
import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { ComposerPromptEditor } from "../../composer/ComposerPromptEditor";
import { composerMorphClassNames } from "./ChatViewComposer.collapse";

const LONG_TEXT =
  "Can you help me restructure the essay so the workflow change lands earlier and more clearly?";

let latest = "";

function Harness(props: { width: number; suggestion: string | null; collapsed?: boolean }) {
  const [draft, setDraft] = useState({ value: "", cursor: 0 });
  latest = draft.value;
  const collapsed = props.collapsed ?? true;
  const morph = composerMorphClassNames({ collapsed, idle: collapsed && !draft.value });
  const pill = { "--pill-left": "0px", "--pill-width": `${props.width}px` } as CSSProperties;
  return (
    <div style={{ ...pill, position: "relative", height: 56, width: props.width }}>
      <div className={morph.editor}>
        <ComposerPromptEditor
          value={draft.value}
          cursor={draft.cursor}
          terminalContexts={[]}
          disabled={false}
          placeholder={LONG_TEXT}
          promptSuggestion={props.suggestion}
          onRemoveTerminalContext={() => {}}
          onChange={(value, cursor) => setDraft({ value, cursor })}
          onPaste={() => {}}
        />
      </div>
    </div>
  );
}

function measure(text: HTMLElement) {
  const line = page.getByTestId("composer-editor").element().getBoundingClientRect();
  return {
    line,
    box: text.getBoundingClientRect(),
    isShortened: text.scrollWidth > text.clientWidth,
    overflow: getComputedStyle(text).textOverflow,
  };
}

describe("collapsed composer placeholder", () => {
  it.each([
    { width: 900, isShortened: false },
    { width: 600, isShortened: true },
    { width: 220, isShortened: true },
  ])("keeps a suggestion and its key hint on one line at $width px", async (expected) => {
    await render(<Harness width={expected.width} suggestion={LONG_TEXT} />);
    const text = page.getByText(LONG_TEXT).element() as HTMLElement;
    const { box, isShortened, line, overflow } = measure(text);
    expect(isShortened).toBe(expected.isShortened);
    expect(overflow).toBe("ellipsis");
    expect(box.height).toBeLessThanOrEqual(line.height + 1);

    const hint = text.parentElement!.querySelector("kbd")!.getBoundingClientRect();
    expect(hint.width).toBeGreaterThan(20);
    expect(hint.left).toBeGreaterThanOrEqual(box.right);
    expect(hint.right).toBeLessThanOrEqual(line.right + 0.5);
    expect(hint.top).toBeGreaterThanOrEqual(line.top - 0.5);
    expect(hint.bottom).toBeLessThanOrEqual(line.bottom + 0.5);
  });

  it("inserts the whole suggestion with Tab when it is shown shortened", async () => {
    await render(<Harness width={220} suggestion={LONG_TEXT} />);
    page.getByTestId("composer-editor").element().focus();
    await userEvent.keyboard("{Tab}");
    await expect.poll(() => latest).toBe(LONG_TEXT);
  });

  it("shortens the normal placeholder too", async () => {
    await render(<Harness width={220} suggestion={null} />);
    const { box, isShortened, line, overflow } = measure(
      page.getByText(LONG_TEXT).element() as HTMLElement,
    );
    expect(isShortened).toBe(true);
    expect(overflow).toBe("ellipsis");
    expect(box.height).toBeLessThanOrEqual(line.height + 1);
  });

  it("shows the whole suggestion when expanded", async () => {
    await render(<Harness width={300} suggestion={LONG_TEXT} collapsed={false} />);
    const text = page.getByText(LONG_TEXT).element();
    expect(text.getClientRects().length).toBeGreaterThan(1);
    expect(getComputedStyle(text).textOverflow).toBe("clip");
  });
});

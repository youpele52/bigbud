import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import type { NativeApi } from "@bigbud/contracts";
import { DEFAULT_BINDINGS } from "../../models/keybindings/keybindings.models.test.helpers";
import { createTerminalKeyEventHandler } from "./TerminalViewport.keybindings";

const platformModifier = (platform: string) =>
  platform === "MacIntel" ? { metaKey: true } : { ctrlKey: true };

afterEach(() => vi.restoreAllMocks());

it.each(["MacIntel", "Win32", "Linux"] as const)(
  "routes focused xterm shortcuts safely on %s",
  async (platform) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    const input = vi.fn();
    const write = vi.fn(async () => undefined);
    const terminal = { input } as never;
    const handler = createTerminalKeyEventHandler({
      terminal,
      terminalRef: { current: terminal },
      threadId: "thread",
      terminalId: "pane",
      keybindingsRef: { current: DEFAULT_BINDINGS },
      api: { terminal: { write } } as unknown as NativeApi,
    });
    const screen = await render(
      <div className="thread-terminal-drawer">
        <div className="xterm">
          <textarea aria-label="Shell" className="xterm-helper-textarea" />
        </div>
      </div>,
    );
    const results: boolean[] = [];
    const shell = screen.getByRole("textbox", { name: "Shell" }).element();
    shell.focus();
    shell.addEventListener("keydown", (event) => results.push(handler(event as KeyboardEvent)));
    const press = (key: string, shiftKey = false) => {
      shell.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          shiftKey,
          bubbles: true,
          cancelable: true,
          ...platformModifier(platform),
        }),
      );
    };

    try {
      press("b");
      expect(results.at(-1)).toBe(platform !== "MacIntel");
      press("p");
      expect(results.at(-1)).toBe(platform !== "MacIntel");
      press("l");
      expect(results.at(-1)).toBe(platform === "MacIntel");
      press("j");
      expect(results.at(-1)).toBe(platform !== "MacIntel");
      press("e", true);
      expect(results.at(-1)).toBe(false);
    } finally {
      await screen.unmount();
    }
  },
);

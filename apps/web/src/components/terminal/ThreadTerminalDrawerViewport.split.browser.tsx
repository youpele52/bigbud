import "../../index.css";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import {
  modShortcut,
  DEFAULT_BINDINGS,
} from "../../models/keybindings/keybindings.models.test.helpers";
import { render } from "vitest-browser-react";
import type { ComponentProps } from "react";
import { normalizeTerminalSplitLayout, splitTerminalLayout } from "../../lib/terminalSplitLayout";
import ThreadTerminalDrawer from "./ThreadTerminalDrawer";
import { ThreadTerminalDrawerViewport } from "./ThreadTerminalDrawerViewport";

vi.mock("./TerminalViewport", () => ({
  TerminalViewport: ({ terminalId }: { terminalId: string }) => (
    <textarea data-pane={terminalId} aria-label={terminalId} className="xterm-helper-textarea" />
  ),
}));

it("renders a downward split within the right pane and preserves the left pane", async () => {
  const layout = splitTerminalLayout(
    normalizeTerminalSplitLayout(undefined, ["a", "b"]),
    "b",
    "c",
    "down",
  );
  const props: ComponentProps<typeof ThreadTerminalDrawerViewport> = {
    threadId: "thread" as never,
    executionTargetId: undefined,
    cwd: "/repo",
    worktreePath: null,
    runtimeEnv: undefined,
    visible: true,
    visibleTerminalIds: ["a", "b", "c"],
    splitLayout: layout,
    resolvedActiveTerminalId: "c",
    terminalLabelById: new Map(),
    focusRequestId: 0,
    resizeEpoch: 0,
    drawerHeight: 400,
    keybindings: [],
    onActiveTerminalChange: vi.fn(),
    onCloseTerminal: vi.fn(),
    onAddTerminalContext: vi.fn(),
  };
  const screen = await render(
    <div style={{ width: 800, height: 400 }}>
      <ThreadTerminalDrawerViewport {...props} />
    </div>,
  );
  try {
    const bounds = (id: string) =>
      screen.container
        .querySelector(`[data-pane="${id}"]`)!
        .parentElement!.parentElement!.getBoundingClientRect();
    const a = bounds("a"),
      b = bounds("b"),
      c = bounds("c");
    expect(a.width).toBeCloseTo(400);
    expect(a.height).toBeCloseTo(400);
    expect(b.height).toBeCloseTo(200);
    expect(c.top).toBeCloseTo(b.bottom);
    expect(c.left).toBeCloseTo(b.left);
    expect(b.left).toBeCloseTo(a.right);
    (screen.getByRole("textbox", { name: "b", exact: true }).element() as HTMLElement).focus();
    expect(props.onActiveTerminalChange).toHaveBeenCalledWith("b");
  } finally {
    await screen.unmount();
  }
});

it.each([
  { mode: "drawer", terminalIds: ["a"] },
  { mode: "panel", terminalIds: ["a", "b"] },
] as const)(
  "shows exactly the two directional actions with configured shortcuts in the $mode",
  async ({ mode, terminalIds }) => {
    const { default: Drawer } = await import("./ThreadTerminalDrawer");
    const split = vi.fn();
    const screen = await render(
      <div style={{ width: 800, height: 400 }}>
        <Drawer
          threadId={"thread" as never}
          cwd="/repo"
          height={400}
          terminalIds={[...terminalIds]}
          activeTerminalId="a"
          terminalGroups={[]}
          activeTerminalGroupId="group-a"
          focusRequestId={0}
          keybindings={[
            { command: "terminal.split", shortcut: modShortcut("k") },
            { command: "terminal.splitDown", shortcut: modShortcut("y", { shiftKey: true }) },
          ]}
          terminalBaseLabel="Terminal"
          terminalLabelOverrides={{}}
          terminalProviderById={{}}
          onSplitTerminal={split}
          onNewTerminal={vi.fn()}
          onActiveTerminalChange={vi.fn()}
          onCloseTerminal={vi.fn()}
          onHeightChange={vi.fn()}
          onAddTerminalContext={vi.fn()}
          onSetTerminalLabelOverride={vi.fn()}
          onClearTerminalLabelOverride={vi.fn()}
          mode={mode}
        />
      </div>,
    );
    try {
      const trigger = screen.getByRole("button", { name: "Split Terminal", exact: true });
      await trigger.click();
      const menu = page.getByRole("menu");
      const bottom = menu.getByRole("menuitem", { name: "Split Bottom", exact: true });
      const right = menu.getByRole("menuitem", { name: "Split Right", exact: true });
      const mac = /mac/i.test(navigator.platform);
      await expect.element(bottom).toMatchTextContent(mac ? "⇧⌘Y" : "Ctrl+Shift+Y");
      await expect.element(right).toMatchTextContent(mac ? "⌘K" : "Ctrl+K");
      expect(menu.getByRole("menuitem").elements()).toHaveLength(2);
      expect(split).not.toHaveBeenCalled();
      await bottom.click();
      await trigger.click();
      await right.click();
      expect(split.mock.calls).toEqual([["down"], ["right"]]);
    } finally {
      await screen.unmount();
    }
  },
);

const closeShortcutProps: ComponentProps<typeof ThreadTerminalDrawer> = {
  threadId: "thread" as never,
  cwd: "/repo",
  height: 400,
  terminalIds: ["first", "focused", "last-created"],
  activeTerminalId: "focused",
  terminalGroups: [
    { id: "group-first", terminalIds: ["first"] },
    { id: "group-focused", terminalIds: ["focused"] },
    { id: "group-last", terminalIds: ["last-created"] },
  ],
  activeTerminalGroupId: "group-focused",
  focusRequestId: 0,
  keybindings: DEFAULT_BINDINGS,
  terminalBaseLabel: "Terminal",
  terminalLabelOverrides: {},
  terminalProviderById: {},
  onSplitTerminal: vi.fn(),
  onNewTerminal: vi.fn(),
  onActiveTerminalChange: vi.fn(),
  onCloseTerminal: vi.fn(),
  onHeightChange: vi.fn(),
  onAddTerminalContext: vi.fn(),
  onSetTerminalLabelOverride: vi.fn(),
  onClearTerminalLabelOverride: vi.fn(),
};

function dispatchCloseShortcut(target: HTMLElement) {
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "w",
      bubbles: true,
      cancelable: true,
      metaKey: /mac/i.test(navigator.platform),
      ctrlKey: !/mac/i.test(navigator.platform),
    }),
  );
}

it("closes the focused terminal in a singleton active group, not the last-created terminal", async () => {
  const onCloseTerminal = vi.fn();
  const screen = await render(
    <div style={{ width: 800, height: 400 }}>
      <ThreadTerminalDrawer {...closeShortcutProps} onCloseTerminal={onCloseTerminal} />
    </div>,
  );
  try {
    const focusedPane = screen.container.querySelector('[data-terminal-pane-id="focused"]');
    expect(focusedPane).not.toBeNull();
    expect(screen.container.querySelectorAll("[data-terminal-pane-id]")).toHaveLength(1);
    const terminal = screen.getByRole("textbox", { name: "focused", exact: true }).element() as
      | HTMLInputElement
      | HTMLTextAreaElement;
    terminal.focus();
    dispatchCloseShortcut(terminal);
    expect(onCloseTerminal).toHaveBeenCalledExactlyOnceWith("focused");
    expect(onCloseTerminal).not.toHaveBeenCalledWith("last-created");
  } finally {
    await screen.unmount();
  }
});

it("opens the close chooser when a focused terminal has no uniquely marked pane", async () => {
  const onCloseTerminal = vi.fn();
  const screen = await render(
    <div style={{ width: 800, height: 400 }}>
      <ThreadTerminalDrawer {...closeShortcutProps} onCloseTerminal={onCloseTerminal} />
    </div>,
  );
  try {
    const surface = screen.container.querySelector(".thread-terminal-drawer")!;
    const ambiguousTerminal = document.createElement("textarea");
    ambiguousTerminal.className = "xterm-helper-textarea";
    ambiguousTerminal.setAttribute("aria-label", "Unidentified terminal");
    surface.append(ambiguousTerminal);
    ambiguousTerminal.focus();
    dispatchCloseShortcut(ambiguousTerminal);
    await expect.element(screen.getByText("Running terminals", { exact: true })).toBeVisible();
    expect(onCloseTerminal).not.toHaveBeenCalled();
  } finally {
    await screen.unmount();
  }
});

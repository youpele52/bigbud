import { useRef } from "react";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { DEFAULT_BINDINGS } from "../../models/keybindings/keybindings.models.test.helpers";
import {
  useChatKeybindings,
  type UseChatKeybindingsInput,
} from "../chat/view/ChatView.keybindings.logic";
import { useTerminalSurfaceShortcuts } from "./useTerminalSurfaceShortcuts";
import { ThreadTerminalDrawerToolbar } from "./ThreadTerminalDrawerToolbar";

const press = (key: string, shiftKey = false) => {
  const mac = /mac/i.test(navigator.platform);
  document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      shiftKey,
      metaKey: mac,
      ctrlKey: !mac,
      bubbles: true,
      cancelable: true,
    }),
  );
};

it("routes editing to the focused surface while preserving global toggles", async () => {
  const drawer = { split: vi.fn(), create: vi.fn(), close: vi.fn() };
  const panel = { split: vi.fn(), create: vi.fn(), close: vi.fn() };
  const fallback: UseChatKeybindingsInput = {
    activeThreadId: "thread",
    activeProject: null,
    terminalState: { terminalOpen: true, activeTerminalId: "wrong-pane" },
    keybindings: DEFAULT_BINDINGS,
    toggleTerminalVisibility: vi.fn(),
    toggleTerminalPanel: vi.fn(),
    setTerminalOpen: vi.fn(),
    splitTerminal: vi.fn(),
    closeTerminal: vi.fn(),
    createNewTerminal: vi.fn(),
    onToggleDiff: vi.fn(),
    runProjectScript: vi.fn(),
  };
  function Surface({ mode, actions }: { mode: string; actions: typeof panel }) {
    const surface = useRef<HTMLElement | null>(null);
    useTerminalSurfaceShortcuts({
      surface,
      keybindings: DEFAULT_BINDINGS,
      activeTerminalId: mode,
      terminalIds: [mode],
      openCloseMenu: vi.fn(),
      ...actions,
    });
    return (
      <aside ref={surface} data-terminal-surface={mode}>
        <div data-terminal-pane-id={mode}>
          <div className="xterm">
            <textarea className="xterm-helper-textarea" aria-label={mode} />
          </div>
        </div>
      </aside>
    );
  }
  function Harness() {
    useChatKeybindings(fallback);
    return (
      <>
        <Surface mode="drawer" actions={drawer} />
        <Surface mode="panel" actions={panel} />
        <input aria-label="Composer" />
      </>
    );
  }
  const screen = await render(<Harness />);
  try {
    for (const [mode, actions, other] of [
      ["drawer", drawer, panel],
      ["panel", panel, drawer],
    ] as const) {
      vi.clearAllMocks();
      (screen.getByRole("textbox", { name: mode, exact: true }).element() as HTMLElement).focus();
      press("d");
      press("d", true);
      press("n");
      press("w");
      expect(actions.split).toHaveBeenNthCalledWith(1, "right");
      expect(actions.split).toHaveBeenNthCalledWith(2, "down");
      expect(actions.create).toHaveBeenCalledOnce();
      expect(actions.close).toHaveBeenCalledExactlyOnceWith(mode);
      expect(other.split).not.toHaveBeenCalled();
      expect(other.close).not.toHaveBeenCalled();
      expect(fallback.splitTerminal).not.toHaveBeenCalled();
      expect(fallback.closeTerminal).not.toHaveBeenCalled();
    }
    (
      screen.getByRole("textbox", { name: "Composer", exact: true }).element() as HTMLElement
    ).focus();
    press("j");
    press("j", true);
    expect(fallback.toggleTerminalVisibility).toHaveBeenCalledOnce();
    expect(fallback.toggleTerminalPanel).toHaveBeenCalledOnce();
  } finally {
    await screen.unmount();
  }
});

it("requires a pane choice from the toolbar X before requesting a close", async () => {
  const onCloseTerminal = vi.fn();
  const screen = await render(
    <ThreadTerminalDrawerToolbar
      hasReachedSplitLimit={false}
      renameTerminalActionLabel="Rename Terminal"
      splitTerminalActionLabel="Split Terminal"
      newTerminalActionLabel="New Terminal"
      closeTerminalActionLabel="Close Terminal"
      resolvedActiveTerminalId="newest-created"
      closeChoices={[
        { id: "newest-created", label: "Terminal 2", show: vi.fn() },
        { id: "older-pane", label: "Terminal 1", show: vi.fn() },
      ]}
      onRenameTerminalAction={vi.fn()}
      onSplitTerminalAction={vi.fn()}
      onNewTerminalAction={vi.fn()}
      onCloseTerminal={onCloseTerminal}
    />,
  );
  try {
    await screen.getByRole("button", { name: "Close Terminal" }).click();
    expect(onCloseTerminal).not.toHaveBeenCalled();
    await expect.element(screen.getByRole("button", { name: "Close Terminal 1" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Close Terminal 2" })).toBeVisible();
    await screen.getByRole("button", { name: "Close Terminal 1" }).click();
    expect(onCloseTerminal).toHaveBeenCalledExactlyOnceWith("older-pane");
  } finally {
    await screen.unmount();
  }
});

it("closes the focused pane, or opens the chooser when pane focus is ambiguous", async () => {
  const close = vi.fn();
  const openCloseMenu = vi.fn();
  function Harness({ identified }: { identified: boolean }) {
    const surface = useRef<HTMLElement | null>(null);
    useTerminalSurfaceShortcuts({
      surface,
      keybindings: DEFAULT_BINDINGS,
      activeTerminalId: "newest-created",
      terminalIds: ["newest-created", "focused-older"],
      openCloseMenu,
      split: vi.fn(),
      create: vi.fn(),
      close,
    });
    return (
      <aside ref={surface} data-terminal-surface="drawer">
        <div {...(identified ? { "data-terminal-pane-id": "focused-older" } : {})}>
          <div className="xterm">
            <textarea className="xterm-helper-textarea" aria-label="focused pane" />
          </div>
        </div>
      </aside>
    );
  }
  const screen = await render(<Harness identified />);
  try {
    screen.getByRole("textbox", { name: "focused pane" }).element().focus();
    press("w");
    expect(close).toHaveBeenCalledExactlyOnceWith("focused-older");
    expect(openCloseMenu).not.toHaveBeenCalled();
  } finally {
    await screen.unmount();
  }
  close.mockClear();
  const ambiguousScreen = await render(<Harness identified={false} />);
  try {
    ambiguousScreen.getByRole("textbox", { name: "focused pane" }).element().focus();
    press("w");
    expect(close).not.toHaveBeenCalled();
    expect(openCloseMenu).toHaveBeenCalledOnce();
  } finally {
    await ambiguousScreen.unmount();
  }
});

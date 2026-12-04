import type {
  KeybindingCommand,
  KeybindingShortcut,
  KeybindingWhenNode,
  ResolvedKeybindingsConfig,
} from "@bigbud/contracts";
import type { ShortcutEventLike } from "./keybindings.models";

export function event(overrides: Partial<ShortcutEventLike> = {}): ShortcutEventLike {
  return {
    key: "j",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...overrides,
  };
}

export function modShortcut(
  key: string,
  overrides: Partial<Omit<KeybindingShortcut, "key">> = {},
): KeybindingShortcut {
  return {
    key,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    modKey: true,
    ...overrides,
  };
}

function whenIdentifier(name: string): KeybindingWhenNode {
  return { type: "identifier", name };
}

function whenNot(node: KeybindingWhenNode): KeybindingWhenNode {
  return { type: "not", node };
}

function whenAnd(left: KeybindingWhenNode, right: KeybindingWhenNode): KeybindingWhenNode {
  return { type: "and", left, right };
}

function whenOr(left: KeybindingWhenNode, right: KeybindingWhenNode): KeybindingWhenNode {
  return { type: "or", left, right };
}

const outsideTerminalOrMac = whenOr(
  whenNot(whenIdentifier("terminalFocus")),
  whenIdentifier("isMac"),
);

interface TestBinding {
  shortcut: KeybindingShortcut;
  command: KeybindingCommand;
  whenAst?: KeybindingWhenNode;
}

function compile(bindings: TestBinding[]): ResolvedKeybindingsConfig {
  return bindings.map((binding) => ({
    command: binding.command,
    shortcut: binding.shortcut,
    ...(binding.whenAst ? { whenAst: binding.whenAst } : {}),
  }));
}

export const DEFAULT_BINDINGS = compile([
  {
    shortcut: modShortcut("j"),
    command: "terminal.toggle",
    whenAst: outsideTerminalOrMac,
  },
  { shortcut: modShortcut("j", { shiftKey: true }), command: "terminalPanel.toggle" },
  {
    shortcut: modShortcut("b"),
    command: "sidebar.toggle",
    whenAst: outsideTerminalOrMac,
  },
  { shortcut: modShortcut(","), command: "settings.toggle" },
  {
    shortcut: modShortcut("f"),
    command: "search.toggle",
    whenAst: whenNot(whenIdentifier("terminalFocus")),
  },
  {
    shortcut: modShortcut("f"),
    command: "terminal.find",
    whenAst: whenIdentifier("terminalFocus"),
  },
  {
    shortcut: modShortcut("d"),
    command: "terminal.split",
    whenAst: whenIdentifier("terminalFocus"),
  },
  {
    shortcut: modShortcut("d", { shiftKey: true }),
    command: "terminal.splitDown",
    whenAst: whenIdentifier("terminalFocus"),
  },
  {
    shortcut: modShortcut("n"),
    command: "terminal.new",
    whenAst: whenIdentifier("terminalFocus"),
  },
  {
    shortcut: modShortcut("w"),
    command: "terminal.close",
    whenAst: whenIdentifier("terminalFocus"),
  },
  {
    shortcut: modShortcut("w"),
    command: "rightPanel.closeTab",
    whenAst: whenNot(whenIdentifier("terminalFocus")),
  },
  {
    shortcut: modShortcut("g"),
    command: "git.toggle",
    whenAst: outsideTerminalOrMac,
  },
  { shortcut: modShortcut("g", { shiftKey: true }), command: "diff.toggle" },
  { shortcut: modShortcut("b", { shiftKey: true }), command: "browser.toggle" },
  { shortcut: modShortcut("e", { shiftKey: true }), command: "files.toggle" },
  {
    shortcut: modShortcut("b", { altKey: true }),
    command: "rightPanel.toggle",
    whenAst: outsideTerminalOrMac,
  },
  {
    shortcut: modShortcut("t"),
    command: "rightPanel.newTab",
    whenAst: outsideTerminalOrMac,
  },
  {
    shortcut: modShortcut("p"),
    command: "commandPalette.toggle",
    whenAst: outsideTerminalOrMac,
  },
  {
    shortcut: modShortcut("l"),
    command: "chat.focus",
    whenAst: outsideTerminalOrMac,
  },
  {
    shortcut: modShortcut("n"),
    command: "chat.new",
    whenAst: whenNot(whenIdentifier("terminalFocus")),
  },
  { shortcut: modShortcut("n", { altKey: true }), command: "chat.newLocal" },
  { shortcut: modShortcut("n", { shiftKey: true }), command: "notes.toggle" },
  { shortcut: modShortcut("s", { shiftKey: true }), command: "sidecar.toggle" },
  { shortcut: modShortcut("t", { shiftKey: true }), command: "planCard.toggle" },
  {
    shortcut: modShortcut("o"),
    command: "project.open",
    whenAst: outsideTerminalOrMac,
  },
  { shortcut: modShortcut("o", { shiftKey: true }), command: "editor.openFavorite" },
  { shortcut: modShortcut("[", { shiftKey: true }), command: "thread.previous" },
  { shortcut: modShortcut("]", { shiftKey: true }), command: "thread.next" },
  { shortcut: modShortcut("1"), command: "thread.jump.1" },
  { shortcut: modShortcut("2"), command: "thread.jump.2" },
  { shortcut: modShortcut("3"), command: "thread.jump.3" },
]);

// Export helper functions for use in split test files
export { whenIdentifier, whenNot, whenAnd, compile };

import {
  THREAD_JUMP_KEYBINDING_COMMANDS,
  type KeybindingRule,
} from "@bigbud/contracts/server/keybindings.ts";
import { parseKeybindingShortcut, parseKeybindingWhenExpression } from "./keybindings.parser";

export const DEFAULT_KEYBINDINGS: ReadonlyArray<KeybindingRule> = [
  { key: "mod+j", command: "terminal.toggle", when: "!terminalFocus || isMac" },
  { key: "mod+shift+j", command: "terminalPanel.toggle" },
  { key: "mod+b", command: "sidebar.toggle", when: "!terminalFocus || isMac" },
  { key: "mod+,", command: "settings.toggle" },
  { key: "mod+f", command: "search.toggle", when: "!terminalFocus" },
  { key: "mod+f", command: "terminal.find", when: "terminalFocus" },
  { key: "mod+d", command: "terminal.split", when: "terminalFocus" },
  { key: "mod+shift+d", command: "terminal.splitDown", when: "terminalFocus" },
  { key: "mod+n", command: "terminal.new", when: "terminalFocus" },
  { key: "mod+w", command: "terminal.close", when: "terminalFocus" },
  { key: "mod+w", command: "rightPanel.closeTab", when: "!terminalFocus" },
  { key: "mod+g", command: "git.toggle", when: "!terminalFocus || isMac" },
  { key: "mod+shift+g", command: "diff.toggle" },
  { key: "mod+shift+b", command: "browser.toggle" },
  { key: "mod+shift+e", command: "files.toggle" },
  { key: "alt+mod+b", command: "rightPanel.toggle", when: "!terminalFocus || isMac" },
  { key: "mod+t", command: "rightPanel.newTab", when: "!terminalFocus || isMac" },
  { key: "mod+p", command: "commandPalette.toggle", when: "!terminalFocus || isMac" },
  { key: "mod+l", command: "chat.focus", when: "!terminalFocus || isMac" },
  { key: "mod+n", command: "chat.new", when: "!terminalFocus" },
  { key: "mod+alt+n", command: "chat.newLocal", when: "!terminalFocus" },
  { key: "mod+shift+n", command: "notes.toggle" },
  { key: "mod+shift+s", command: "sidecar.toggle" },
  { key: "mod+shift+t", command: "planCard.toggle" },
  { key: "mod+o", command: "project.open", when: "!terminalFocus || isMac" },
  { key: "mod+shift+o", command: "editor.openFavorite" },
  { key: "mod+shift+[", command: "thread.previous" },
  { key: "mod+shift+]", command: "thread.next" },
  ...THREAD_JUMP_KEYBINDING_COMMANDS.map((command, index) => ({
    key: `mod+${index + 1}`,
    command,
  })),
];

export const DEFAULT_RESOLVED_KEYBINDINGS = DEFAULT_KEYBINDINGS.map(({ command, key, when }) => {
  const shortcut = parseKeybindingShortcut(key);
  const whenAst = when ? parseKeybindingWhenExpression(when) : null;
  if (!shortcut || (when && !whenAst)) throw new Error(`Invalid default binding: ${command}`);
  return whenAst ? { command, shortcut, whenAst } : { command, shortcut };
});

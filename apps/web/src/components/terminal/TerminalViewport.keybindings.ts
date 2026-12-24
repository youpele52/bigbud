import { type Terminal } from "@xterm/xterm";
import { useRef, type MutableRefObject } from "react";
import type { KeybindingCommand, NativeApi, ResolvedKeybindingsConfig } from "@bigbud/contracts";
import {
  isTerminalClearShortcut,
  terminalDeleteShortcutData,
  terminalNavigationShortcutData,
} from "../../models/keybindings";
import {
  dispatchRegisteredWindowShortcutHandlers,
  resolveShortcutCommandForEvent,
} from "../keybindings/shortcutDispatchCoordinator";
import { writeSystemMessage } from "./ThreadTerminalDrawer.logic";

const TERMINAL_PASSTHROUGH_COMMANDS = new Set<KeybindingCommand>([
  "terminal.toggle",
  "terminalPanel.toggle",
  "terminal.split",
  "terminal.splitDown",
  "terminal.new",
  "terminal.close",
  "git.toggle",
  "diff.toggle",
  "browser.toggle",
  "files.toggle",
  "rightPanel.toggle",
  "rightPanel.newTab",
  "rightPanel.closeTab",
  "commandPalette.toggle",
  "sidebar.toggle",
  "settings.toggle",
  "search.toggle",
  "chat.new",
  "chat.newLocal",
  "notes.toggle",
  "project.open",
]);

export interface UseTerminalKeybindingsProps {
  keybindings: ResolvedKeybindingsConfig;
}

interface AttachTerminalKeybindingsInput {
  readonly terminal: Terminal;
  readonly terminalRef: MutableRefObject<Terminal | null>;
  readonly threadId: string;
  readonly terminalId: string;
  readonly keybindingsRef: MutableRefObject<ResolvedKeybindingsConfig>;
  readonly api: NativeApi;
  readonly acceptsInput?: () => boolean;
  readonly writeNotice?: (terminal: Terminal, message: string) => void;
  /** Ordered input lane of the view; shortcuts then share the coalescing queue with typing. */
  readonly sendInput?: (data: string) => void;
  /** Opens the view's find bar; without it the find shortcut is left to the app. */
  readonly onFind?: () => void;
  /** → or Tab accepting a command suggestion; true when the key was used. */
  readonly onSuggestionKey?: (event: KeyboardEvent) => boolean;
}

interface TerminalKeyEventHandlerInput extends Omit<AttachTerminalKeybindingsInput, "terminal"> {
  readonly terminal: Pick<Terminal, "input">;
}

/** Keep changing keybinding configuration available to the terminal session. */
export function useTerminalKeybindings({
  keybindings,
}: UseTerminalKeybindingsProps): MutableRefObject<ResolvedKeybindingsConfig> {
  const keybindingsRef = useRef(keybindings);
  keybindingsRef.current = keybindings;
  return keybindingsRef;
}

function isExactShiftEnter(event: KeyboardEvent): boolean {
  return (
    event.key === "Enter" && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
  );
}

function suppressShiftEnter(event: KeyboardEvent, terminal: Pick<Terminal, "input">): boolean {
  if (!isExactShiftEnter(event) || event.isComposing || event.keyCode === 229) {
    return false;
  }

  event.preventDefault();
  event.stopPropagation();
  if (event.type === "keydown") {
    terminal.input("\u000a", true);
  }
  return true;
}

export function createTerminalKeyEventHandler({
  terminal,
  terminalRef,
  threadId,
  terminalId,
  keybindingsRef,
  api,
  acceptsInput = () => true,
  writeNotice = writeSystemMessage,
  sendInput,
  onFind,
  onSuggestionKey,
}: TerminalKeyEventHandlerInput): (event: KeyboardEvent) => boolean {
  const sendTerminalInput = async (data: string, fallbackError: string) => {
    const activeTerminal = terminalRef.current;
    if (!activeTerminal || !acceptsInput()) return;
    if (sendInput) {
      sendInput(data);
      return;
    }
    try {
      await api.terminal.write({ threadId, terminalId, data });
    } catch (error) {
      if (terminalRef.current === activeTerminal && acceptsInput()) {
        writeNotice(activeTerminal, error instanceof Error ? error.message : fallbackError);
      }
    }
  };

  return (event) => {
    if (acceptsInput() && suppressShiftEnter(event, terminal)) {
      return false;
    }

    if (event.type === "keydown" && dispatchRegisteredWindowShortcutHandlers(event)) {
      return false;
    }

    const currentKeybindings = keybindingsRef.current;
    const command = resolveShortcutCommandForEvent(event, currentKeybindings, {
      context: { terminalFocus: true, terminalOpen: true },
    });
    if (command === "terminal.find" && onFind) {
      if (event.type === "keydown") {
        event.preventDefault();
        event.stopPropagation();
        onFind();
      }
      return false;
    }
    // Let only app commands with a focused-terminal handler pass through xterm. Script commands
    // and commands that cannot be handled remain ordinary terminal input unless an app handler
    // actually prevents the event during capture.
    if (command && TERMINAL_PASSTHROUGH_COMMANDS.has(command)) return false;

    if (!acceptsInput()) return false;

    // Only while a suggestion is visible and still matches; otherwise the key reaches the shell.
    if (onSuggestionKey?.(event)) return false;

    const navigationData = terminalNavigationShortcutData(event);
    if (navigationData !== null) {
      event.preventDefault();
      event.stopPropagation();
      void sendTerminalInput(navigationData, "Failed to move cursor");
      return false;
    }

    const deleteData = terminalDeleteShortcutData(event);
    if (deleteData !== null) {
      event.preventDefault();
      event.stopPropagation();
      void sendTerminalInput(deleteData, "Failed to delete terminal input");
      return false;
    }

    if (!isTerminalClearShortcut(event)) return true;
    event.preventDefault();
    event.stopPropagation();
    void sendTerminalInput("\u000c", "Failed to clear terminal");
    return false;
  };
}

export function attachTerminalKeybindings(input: AttachTerminalKeybindingsInput): void {
  input.terminal.attachCustomKeyEventHandler(createTerminalKeyEventHandler(input));
}

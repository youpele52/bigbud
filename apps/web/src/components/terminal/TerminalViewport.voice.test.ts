import type { Terminal } from "@xterm/xterm";
import type { VoiceCommand, VoiceEvent } from "@bigbud/contracts/voice";
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachTerminalVoiceTarget, formatTerminalDictation } from "./TerminalViewport.voice";

function fixture(options: { bracketed?: boolean; admit?: boolean; focused?: boolean } = {}) {
  const commands: VoiceCommand[] = [];
  let listener: ((event: VoiceEvent) => void) | undefined;
  const unsubscribe = vi.fn();
  vi.stubGlobal("window", {
    desktopBridge: {
      getWindowRole: () => "main",
      voice: {
        getState: vi.fn(),
        subscribe: (next: (event: VoiceEvent) => void) => {
          listener = next;
          return unsubscribe;
        },
        command: async (command: VoiceCommand) => {
          commands.push(command);
        },
      },
    },
  });
  const textarea = Object.assign(new EventTarget(), {
    ownerDocument: { activeElement: null as unknown },
  });
  if (options.focused) textarea.ownerDocument.activeElement = textarea;
  const paste = vi.fn();
  const terminal = {
    textarea,
    paste,
    modes: { bracketedPasteMode: options.bracketed ?? true },
  } as unknown as Terminal;
  const dispose = attachTerminalVoiceTarget({
    terminal,
    threadId: "thread 1",
    terminalId: "term",
    admitInput: () => options.admit ?? true,
  });
  const emit = (event: VoiceEvent) => listener?.(event);
  return { commands, dispose, emit, paste, textarea, unsubscribe };
}

const TARGET = "terminal-thread%201-term";

describe("terminal voice target", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("registers while focused and unregisters on blur and dispose", () => {
    const { commands, dispose, textarea, unsubscribe } = fixture({ focused: true });
    expect(commands).toEqual([{ type: "text-target", target: TARGET }]);
    textarea.dispatchEvent(new Event("blur"));
    textarea.dispatchEvent(new Event("focus"));
    dispose();
    expect(commands.map((command) => command.type === "text-target" && command.target)).toEqual([
      TARGET,
      null,
      TARGET,
      null,
    ]);
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("pastes dictation for its own target and acknowledges delivery", () => {
    const { commands, emit, paste, textarea } = fixture();
    textarea.dispatchEvent(new Event("focus"));
    emit({ type: "insert", id: "other", target: "terminal-elsewhere", text: "no" });
    emit({ type: "insert", id: "d1", target: TARGET, text: "fix the tests" });
    expect(paste).toHaveBeenCalledExactlyOnceWith("fix the tests");
    expect(commands.at(-1)).toEqual({ type: "inserted", id: "d1", delivered: true });
  });

  it("stays silent when unfocused and declines when the pane does not accept input", () => {
    const blurred = fixture();
    blurred.emit({ type: "insert", id: "d1", target: TARGET, text: "hello" });
    expect(blurred.paste).not.toHaveBeenCalled();
    expect(blurred.commands).toEqual([]);
    vi.unstubAllGlobals();
    const closed = fixture({ focused: true, admit: false });
    closed.emit({ type: "insert", id: "d2", target: TARGET, text: "hello" });
    expect(closed.paste).not.toHaveBeenCalled();
    expect(closed.commands.at(-1)).toEqual({ type: "inserted", id: "d2", delivered: false });
  });

  it("keeps multi-line dictation on one line unless the program uses bracketed paste", () => {
    expect(formatTerminalDictation("first line\nsecond\r\n third", false)).toBe(
      "first line second third",
    );
    expect(formatTerminalDictation("first\nsecond", true)).toBe("first\nsecond");
    const { emit, paste } = fixture({ focused: true, bracketed: false });
    emit({ type: "insert", id: "d1", target: TARGET, text: "ls\nrm -rf build" });
    expect(paste).toHaveBeenCalledExactlyOnceWith("ls rm -rf build");
  });
});

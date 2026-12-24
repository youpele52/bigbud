/** A real xterm with command suggestions attached, for the browser tests. */
import "@xterm/xterm/css/xterm.css";
import { Terminal } from "@xterm/xterm";
import { vi } from "vitest";
import type { TerminalSuggestionSettings } from "./TerminalSuggestion";
import { applyTerminalForegroundEvents } from "../../stores/terminal/terminalForeground.store";
import { attachTerminalSuggestion } from "./TerminalSuggestion";

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
export const PROMPT = "\u001b]133;A;bb=1;native=none\u0007$ ";
/** A tagged command start carrying the uncut command. */
export const start = (command: string) =>
  `\u001b]133;C;bb=1;cmdline_url=${encodeURIComponent(command)};cmdline_full=1\u0007`;

export function setForeground(terminalId: string, running = false) {
  applyTerminalForegroundEvents([
    {
      type: "activity",
      threadId: "thread-1",
      terminalId,
      createdAt: "2026-12-24T00:00:00.000Z",
      hasRunningSubprocess: running,
      subprocessKnown: true,
    },
  ]);
}

const keyEvent = (init: KeyboardEventInit, type = "keydown") =>
  new KeyboardEvent(type, { cancelable: true, ...init });

let count = 0;
/** The terminal id of the fixture created last. */
export const lastTerminalId = () => `term-${count}`;
export function fixture(
  options: {
    predictionPending?: boolean;
    foregroundKnown?: boolean;
    /** The shell has a child process (gitstatusd, `cmd &`, a foreground program). */
    foregroundRunning?: boolean;
    settings?: Partial<TerminalSuggestionSettings>;
    /** The controller's clock; every pass of its tracking work reads it. */
    now?: () => number;
    size?: { cols: number; rows: number; scrollback: number };
    history?: string[];
    ai?: (
      input: { line: string },
      init?: { readonly signal?: AbortSignal },
    ) => Promise<{ suffix: string | null }>;
  } = {},
) {
  const terminalId = `term-${++count}`;
  const container = document.createElement("div");
  container.style.cssText = "width:640px;height:320px";
  document.body.append(container);
  const size = options.size ?? { cols: 60, rows: 10, scrollback: 1000 };
  const terminal = new Terminal({ ...size, allowProposedApi: true });
  terminal.open(container);
  if (options.foregroundKnown !== false) setForeground(terminalId, options.foregroundRunning);
  const suggestion = attachTerminalSuggestion(terminal, {
    threadId: "thread-1",
    terminalId,
    prediction: { hasPending: () => options.predictionPending ?? false },
    ...(options.now ? { now: options.now } : {}),
  });
  suggestion.setSettings({
    terminalCommandHistorySuggestions: true,
    terminalCommandSuggestionsWithShellSuggestions: "shell",
    terminalCommandAiSuggestions: options.ai !== undefined,
    textGenerationProvider: "claudeAgent",
    textGenerationModel: "claude-haiku-4-5",
    ...options.settings,
  });
  const write = (data: string) => new Promise<void>((resolve) => terminal.write(data, resolve));
  const sent: string[] = [];
  // Like the server: the full list once, then nothing new for a known revision.
  const commandHistoryList = vi.fn(async (input: { knownRevision?: string }) => ({
    scopeKey: `scope-${terminalId}`,
    revision: "g:1",
    ...(input.knownRevision ? {} : { full: options.history ?? ["git status", "git push"] }),
  }));
  suggestion.connect({
    api: {
      terminal: {
        commandHistoryList,
        commandHistoryRecord: vi.fn(async () => ({ accepted: true })),
        commandSuggestionAi: options.ai,
      },
    } as never,
    // A local shell: every key is echoed at once.
    send: (data) => {
      sent.push(data);
      suggestion.input(data);
      void write(data);
    },
    queueIdle: () => true,
  });
  const type = async (text: string) => {
    for (const char of text) {
      sent.push(char);
      suggestion.input(char);
      await write(char);
    }
    await sleep(120);
  };
  const drawn = () => {
    const layer = container.querySelector<HTMLElement>(".terminal-command-suggestion");
    return layer && layer.style.display !== "none" ? layer.textContent : null;
  };
  return {
    terminal,
    suggestion,
    write,
    type,
    drawn,
    key: keyEvent,
    sent,
    commandHistoryList,
    container,
    dispose() {
      suggestion.dispose();
      terminal.dispose();
      container.remove();
    },
  };
}

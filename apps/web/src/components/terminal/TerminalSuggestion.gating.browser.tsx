import { afterEach, describe, expect, it, vi } from "vitest";
import { fixture, PROMPT, sleep, start } from "./TerminalSuggestion.fixture";

/** A clock in the corner of the screen: output that leaves the command line as it is. */
const clock = (second: number) =>
  `\u001b7\u001b[1;50H12:00:${String(second).padStart(2, "0")}\u001b8`;

const settingsOn = {
  terminalCommandHistorySuggestions: true,
  terminalCommandSuggestionsWithShellSuggestions: "shell",
  terminalCommandAiSuggestions: false,
  textGenerationProvider: "claudeAgent",
  textGenerationModel: "claude-haiku-4-5",
} as const;

afterEach(() => {
  document.body.replaceChildren();
});

describe("when command suggestions run", () => {
  it("suggests in a marked pane whose shell keeps a child process", async () => {
    // powerlevel10k's gitstatusd, an async prompt worker or `cmd &`: the poll reports running.
    const f = fixture({ foregroundRunning: true });
    try {
      await f.write(PROMPT);
      await f.type("git p");
      expect(f.drawn()).toBe("ush");
      expect(f.suggestion.tryAccept(f.key({ key: "Tab", keyCode: 9 }))).toBe(true);
      expect(f.sent.at(-1)).toBe("ush");
      // A tagged command start still means a program is in front: nothing until the next prompt.
      f.suggestion.input("\r");
      await f.write(`\r\n${start("git push")}`);
      await f.type("git p");
      expect(f.drawn()).toBeNull();
      expect(f.suggestion.tryAccept(f.key({ key: "Tab", keyCode: 9 }))).toBe(false);
    } finally {
      f.dispose();
    }
  });

  it("shows no ghost over a remote shell whose own integration sends an untagged D", async () => {
    const f = fixture({ foregroundRunning: true });
    try {
      await f.write(PROMPT);
      f.suggestion.input("\r");
      await f.write(`\r\n${start("ssh host")}`);
      // The remote shell's iTerm2- or WezTerm-style marks: D, A and B without bigbud's tag.
      await f.write("\u001b]133;D;0\u0007\u001b]133;A\u0007remote $ \u001b]133;B\u0007");
      await sleep(1100);
      await f.type("git p");
      expect(f.drawn()).toBeNull();
      expect(f.suggestion.tryAccept(f.key({ key: "Tab", keyCode: 9 }))).toBe(false);
    } finally {
      f.dispose();
    }
  });

  it("suggests at the first prompt after a full-screen program exits", async () => {
    const f = fixture();
    try {
      await f.write(PROMPT);
      f.suggestion.input("\r");
      await f.write(`\r\n${start("vim notes")}\u001b[?1049h\u001b[H~\r\n~`);
      f.suggestion.input(":");
      await f.write("\u001b[2;1H:");
      f.suggestion.input("q");
      await f.write("q");
      f.suggestion.input("\r");
      await f.write(`\u001b[?1049l\u001b]133;D;0\u0007\r\n${PROMPT}`);
      await f.type("git p");
      expect(f.drawn()).toBe("ush");
    } finally {
      f.dispose();
    }
  });

  it("keeps screen panes off while the shell has a child process", async () => {
    const f = fixture({ foregroundRunning: true });
    try {
      await f.write("$ ");
      await sleep(250);
      await f.type("git p");
      expect(f.drawn()).toBeNull();
    } finally {
      f.dispose();
    }
  });

  it("keeps an AI request in flight while periodic output repaints the line", async () => {
    let finish: ((suffix: string | null) => void) | undefined;
    const signals: AbortSignal[] = [];
    const ai = vi.fn(
      (_input: { line: string }, init?: { readonly signal?: AbortSignal }) =>
        new Promise<{ suffix: string | null }>((resolve) => {
          signals.push(init!.signal!);
          finish = (suffix) => resolve({ suffix });
        }),
    );
    const f = fixture({ ai, history: [] });
    try {
      await f.write(PROMPT);
      await f.type("docker co");
      await expect.poll(() => ai.mock.calls.length, { timeout: 1000 }).toBe(1);
      for (let second = 0; second < 8; second++) {
        await f.write(clock(second));
        await sleep(200);
      }
      expect(ai).toHaveBeenCalledOnce();
      expect(signals[0]!.aborted).toBe(false);
      finish!("mpose up -d");
      await expect.poll(f.drawn, { timeout: 1000 }).toBe("mpose up -d");
      // A key still cancels.
      await f.type("m");
      await expect.poll(() => ai.mock.calls.length, { timeout: 2000 }).toBe(2);
      await f.type("p");
      expect(signals[1]!.aborted).toBe(true);
    } finally {
      f.dispose();
    }
  });

  it("does no per-write work with both sources off and works again once turned on", async () => {
    const now = vi.fn(() => performance.now());
    const f = fixture({
      now,
      settings: { terminalCommandHistorySuggestions: false, terminalCommandAiSuggestions: false },
    });
    try {
      await f.write(PROMPT);
      await sleep(20);
      now.mockClear();
      // No tracking, quiet-window timer or repaint per write.
      for (let second = 0; second < 5; second++) await f.write(clock(second));
      await sleep(120);
      expect(now).not.toHaveBeenCalled();
      expect(f.commandHistoryList).not.toHaveBeenCalled();

      // The prompt marker was still followed while off.
      f.suggestion.setSettings(settingsOn);
      await sleep(20);
      expect(f.commandHistoryList).toHaveBeenCalledOnce();
      await f.type("git p");
      expect(f.drawn()).toBe("ush");
    } finally {
      f.dispose();
    }
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadId } from "@bigbud/contracts";
import { terminalEventBufferKey } from "../../stores/terminal/helpers.events.store";
import { useTerminalStateStore } from "../../stores/terminal/terminal.store";
import { fixture, lastTerminalId, PROMPT, sleep, start } from "./TerminalSuggestion.fixture";

afterEach(() => {
  document.body.replaceChildren();
});

describe("command suggestions on a real emulator", () => {
  it("draws the rest of a history command after a typed prefix without touching the buffer", async () => {
    const f = fixture();
    try {
      await f.write(PROMPT);
      await sleep(20);
      expect(f.commandHistoryList).toHaveBeenCalledOnce();
      await f.type("git p");
      expect(f.drawn()).toBe("ush");
      expect(f.terminal.buffer.active.getLine(0)!.translateToString(true)).toBe("$ git p");
      const layer = f.container.querySelector<HTMLElement>(".terminal-command-suggestion")!;
      expect(layer.getAttribute("aria-hidden")).toBe("true");
      expect(getComputedStyle(layer).pointerEvents).toBe("none");
    } finally {
      f.dispose();
    }
  });

  it.each([
    ["→", { key: "ArrowRight", keyCode: 39 }],
    ["Tab", { key: "Tab", keyCode: 9 }],
  ])("inserts exactly the suffix with %s and never Enter", async (_name, init) => {
    const f = fixture();
    try {
      await f.write(PROMPT);
      await f.type("git s");
      expect(f.drawn()).toBe("tatus");
      const down = f.key(init);
      expect(f.suggestion.tryAccept(down)).toBe(true);
      expect(down.defaultPrevented).toBe(true);
      expect(f.suggestion.tryAccept(f.key(init, "keyup"))).toBe(true);
      expect(f.sent.at(-1)).toBe("tatus");
      expect(f.sent.join("")).not.toMatch(/[\r\n]/);
      await sleep(20);
      expect(f.terminal.buffer.active.getLine(0)!.translateToString(true)).toBe("$ git status");
      expect(f.drawn()).toBeNull();
    } finally {
      f.dispose();
    }
  });

  it("lets Tab reach the shell when no ghost is shown", async () => {
    const f = fixture();
    try {
      await f.write(PROMPT);
      await f.type("xyz");
      expect(f.drawn()).toBeNull();
      expect(f.suggestion.tryAccept(f.key({ key: "Tab", keyCode: 9 }))).toBe(false);
    } finally {
      f.dispose();
    }
  });

  it("never accepts during IME composition", async () => {
    const f = fixture();
    try {
      await f.write(PROMPT);
      await f.type("git p");
      const composing = f.key({ key: "ArrowRight", keyCode: 229, isComposing: true });
      expect(f.suggestion.tryAccept(composing)).toBe(false);
    } finally {
      f.dispose();
    }
  });

  it("shows nothing in an alternate-screen program, while scrolled up, or with guesses pending", async () => {
    const alternate = fixture();
    try {
      await alternate.write(PROMPT);
      await alternate.type("git p");
      await alternate.write("\u001b[?1049h");
      await sleep(80);
      expect(alternate.drawn()).toBeNull();
    } finally {
      alternate.dispose();
    }
    const scrolled = fixture();
    try {
      await scrolled.write(`${"line\r\n".repeat(30)}${PROMPT}`);
      await scrolled.type("git p");
      expect(scrolled.drawn()).toBe("ush");
      scrolled.terminal.scrollLines(-5);
      await sleep(40);
      expect(scrolled.drawn()).toBeNull();
    } finally {
      scrolled.dispose();
    }
    const predicted = fixture({ predictionPending: true });
    try {
      await predicted.write(PROMPT);
      await predicted.type("git p");
      expect(predicted.drawn()).toBeNull();
    } finally {
      predicted.dispose();
    }
  });

  it("turns suggestions off while the foreground is unknown or an agent runs", async () => {
    const unknown = fixture({ foregroundKnown: false });
    try {
      await unknown.write(PROMPT);
      await unknown.type("git p");
      expect(unknown.drawn()).toBeNull();
      expect(unknown.suggestion.tryAccept(unknown.key({ key: "Tab", keyCode: 9 }))).toBe(false);
    } finally {
      unknown.dispose();
    }
    const agent = fixture();
    const key = terminalEventBufferKey("thread-1" as ThreadId, lastTerminalId());
    try {
      useTerminalStateStore.setState((state) => ({
        terminalAgentProviderByKey: { ...state.terminalAgentProviderByKey, [key]: "codex" },
      }));
      await agent.write(PROMPT);
      await agent.type("git p");
      expect(agent.drawn()).toBeNull();
    } finally {
      useTerminalStateStore.setState((state) => {
        const { [key]: _agent, ...rest } = state.terminalAgentProviderByKey;
        return { terminalAgentProviderByKey: rest };
      });
      agent.dispose();
    }
  });

  it("never takes → or Tab in a pane whose shell reports its own suggestions", async () => {
    const f = fixture();
    try {
      await f.write("\u001b]133;A;bb=1;native=zsh-autosuggestions\u0007$ ");
      await f.type("git s");
      expect(f.drawn()).toBeNull();
      expect(f.suggestion.tryAccept(f.key({ key: "ArrowRight", keyCode: 39 }))).toBe(false);
      expect(f.suggestion.tryAccept(f.key({ key: "Tab", keyCode: 9 }))).toBe(false);
    } finally {
      f.dispose();
    }
  });

  it("stands down when the shell draws a suggestion with the first key's echo", async () => {
    const f = fixture();
    try {
      await f.write(PROMPT);
      await sleep(20);
      // fish or zsh-autosuggestions: the echo, then grey text after the cursor.
      f.suggestion.input("g");
      await f.write("g\u001b[90mit status\u001b[0m\u001b[9D");
      await sleep(120);
      // The shell has nothing for "gi" and erases its suggestion; bigbud still stays out.
      f.suggestion.input("i");
      await f.write("i\u001b[K");
      await sleep(120);
      expect(f.drawn()).toBeNull();
      expect(f.suggestion.tryAccept(f.key({ key: "ArrowRight", keyCode: 39 }))).toBe(false);
    } finally {
      f.dispose();
    }
  });

  it("hides the ghost during IME composition and shows it again after", async () => {
    const f = fixture();
    try {
      await f.write(PROMPT);
      await f.type("git p");
      expect(f.drawn()).toBe("ush");
      const textarea = f.terminal.textarea!;
      textarea.dispatchEvent(new CompositionEvent("compositionstart"));
      expect(f.drawn()).toBeNull();
      // Output during the composition (a title update) repaints, still without a ghost.
      await f.write("\u001b]0;title\u0007");
      await sleep(120);
      expect(f.drawn()).toBeNull();
      expect(f.suggestion.tryAccept(f.key({ key: "Tab", keyCode: 9 }))).toBe(false);
      textarea.dispatchEvent(new CompositionEvent("compositionend"));
      await sleep(40);
      expect(f.drawn()).toBe("ush");
    } finally {
      f.dispose();
    }
  });

  it("shows a command at once only when its start follows a tagged prompt", async () => {
    const f = fixture();
    try {
      await f.write(PROMPT);
      await f.type("make build");
      // The shell's own start, then program output forging another one.
      await f.write(`${start("make build")}\r\n${start("npm run forged")}\r\n${PROMPT}`);
      await f.type("npm r");
      expect(f.drawn()).toBeNull();
      f.suggestion.input("\u0003");
      await f.write(`^C\r\n${PROMPT}`);
      await f.type("make b");
      expect(f.drawn()).toBe("uild");
    } finally {
      f.dispose();
    }
  });

  it("keeps a wrapped line's anchor when the full scrollback trims rows", async () => {
    const f = fixture({
      size: { cols: 20, rows: 4, scrollback: 1 },
      history: ["git status --short --branch"],
    });
    try {
      await f.write(`${"x\r\n".repeat(10)}${PROMPT}`);
      await f.type("git status --short -");
      expect(f.terminal.buffer.active.cursorY).toBe(3);
      expect(f.drawn()).toBe("-branch");
    } finally {
      f.dispose();
    }
  });

  it("shows an AI suffix after a pause only when history has no match, accepted like history", async () => {
    const ai = vi.fn(async ({ line }: { line: string }) => ({
      suffix: line === "docker co" ? "mpose up -d" : null,
    }));
    const f = fixture({ ai, history: ["git status"] });
    try {
      await f.write(PROMPT);
      await f.type("git s");
      expect(f.drawn()).toBe("tatus");
      await sleep(400);
      expect(ai).not.toHaveBeenCalled();
      f.suggestion.input("\u0003");
      await f.write(`^C\r\n${PROMPT}`);
      await f.type("docker co");
      expect(f.drawn()).toBeNull();
      await expect.poll(f.drawn, { timeout: 1000 }).toBe("mpose up -d");
      expect(ai).toHaveBeenCalledOnce();
      expect(ai.mock.calls[0]![0]).toMatchObject({ threadId: "thread-1", line: "docker co" });
      expect(f.suggestion.tryAccept(f.key({ key: "Tab", keyCode: 9 }))).toBe(true);
      expect(f.sent.at(-1)).toBe("mpose up -d");
      expect(f.sent.join("")).not.toMatch(/[\r\n]/);
      await sleep(20);
      expect(f.terminal.buffer.active.getLine(1)!.translateToString(true)).toBe(
        "$ docker compose up -d",
      );
    } finally {
      f.dispose();
    }
  });
});

import "@xterm/xterm/css/xterm.css";
import { Terminal } from "@xterm/xterm";
import { describe, expect, it } from "vitest";
import { attachTerminalPrediction } from "./TerminalPrediction";

const DELAY_MS = 100;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A shell on a slow link: it echoes (or swallows) each key `DELAY_MS` after it is typed. */
function fixture() {
  const container = document.createElement("div");
  container.style.cssText = "width:640px;height:320px";
  document.body.append(container);
  const terminal = new Terminal({ cols: 60, rows: 10, allowProposedApi: true });
  terminal.open(container);
  const prediction = attachTerminalPrediction(terminal);
  let hidden = false;
  let line = "";
  const write = (data: string) => new Promise<void>((resolve) => terminal.write(data, resolve));
  const respond = (key: string) => {
    if (key === "\r") {
      const command = line;
      line = "";
      if (command === "sudo ls") {
        hidden = true;
        return write("\r\n[sudo] password for me: ");
      }
      hidden = false;
      return write("\r\n$ ");
    }
    if (hidden) return Promise.resolve();
    line += key;
    return write(key);
  };
  const layer = () => container.querySelector<HTMLElement>(".terminal-prediction");
  /** Text of the guesses on screen, or null when nothing is drawn. */
  const drawn = () => {
    const node = layer();
    if (!node || node.style.display === "none") return null;
    return [...node.children]
      .filter((child) => (child as HTMLElement).style.display !== "none")
      .map((child) => child.textContent)
      .join("");
  };
  const type = (key: string) => {
    prediction.input(key);
    setTimeout(() => void respond(key), DELAY_MS);
  };
  return {
    terminal,
    prediction,
    container,
    write,
    type,
    drawn,
    layer,
    dispose() {
      prediction.dispose();
      terminal.dispose();
      container.remove();
    },
  };
}

describe("predictive typing on a real emulator", () => {
  it("draws typed characters before the delayed echo, without writing them to the buffer", async () => {
    const f = fixture();
    try {
      await f.write("$ ");
      f.type("l");
      expect(f.drawn()).toBeNull();
      await sleep(DELAY_MS + 80);
      f.type("s");
      expect(f.drawn()).toContain("s");
      expect(f.terminal.buffer.active.getLine(0)!.translateToString(true)).toBe("$ l");
      expect(f.layer()!.getAttribute("aria-hidden")).toBe("true");
      expect(getComputedStyle(f.layer()!).pointerEvents).toBe("none");
      const cell = f.layer()!.firstElementChild!.getBoundingClientRect();
      const screen = f.container.querySelector(".xterm-screen")!.getBoundingClientRect();
      expect(Math.round(cell.left - screen.left)).toBe(Math.round((screen.width / 60) * 3));
      await expect.poll(f.drawn).toBeNull();
      expect(f.terminal.buffer.active.getLine(0)!.translateToString(true)).toBe("$ ls");
    } finally {
      f.dispose();
    }
  });

  it("never draws anything at a hidden prompt", async () => {
    const f = fixture();
    try {
      await f.write("$ ");
      for (const key of "sudo ls") {
        f.type(key);
        await sleep(DELAY_MS + 40);
      }
      f.type("\r");
      await sleep(DELAY_MS + 80);
      const seen: Array<string | null> = [];
      const observer = new MutationObserver(() => seen.push(f.drawn()));
      observer.observe(f.container, { subtree: true, childList: true, attributes: true });
      for (const key of "hunter2") {
        f.type(key);
        expect(f.drawn()).toBeNull();
        await sleep(40);
        expect(f.drawn()).toBeNull();
      }
      await sleep(700);
      observer.disconnect();
      expect(seen.filter((text) => text !== null)).toEqual([]);
    } finally {
      f.dispose();
    }
  });

  it("draws nothing over history while the view is scrolled up", async () => {
    const f = fixture();
    try {
      await f.write(`${"old line\r\n".repeat(30)}$ `);
      f.type("a");
      await sleep(DELAY_MS + 80);
      f.prediction.input("b");
      expect(f.drawn()).toContain("b");
      f.terminal.scrollLines(-5);
      await expect.poll(f.drawn, { interval: 10, timeout: 200 }).toBeNull();
      f.terminal.scrollToBottom();
      await expect.poll(f.drawn, { interval: 10, timeout: 200 }).toContain("b");
    } finally {
      f.dispose();
    }
  });

  it("removes its guesses when switched off, resized or disposed", async () => {
    const f = fixture();
    try {
      await f.write("$ ");
      f.type("a");
      await sleep(DELAY_MS + 80);
      f.prediction.input("b");
      expect(f.drawn()).toContain("b");
      f.prediction.setEnabled(false);
      expect(f.drawn()).toBeNull();
      f.prediction.input("c");
      expect(f.drawn()).toBeNull();
      f.prediction.setEnabled(true);
      f.terminal.resize(50, 10);
      expect(f.drawn()).toBeNull();
      f.prediction.dispose();
      expect(f.layer()).toBeNull();
    } finally {
      f.dispose();
    }
  });
});

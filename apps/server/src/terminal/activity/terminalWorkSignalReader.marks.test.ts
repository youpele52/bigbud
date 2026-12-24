import { describe, expect, it } from "vitest";
import {
  decodeCutTerminalValue,
  TerminalWorkSignalReader,
  type TerminalShellMark,
} from "./terminalWorkSignalReader.ts";

function reader() {
  const marks: TerminalShellMark[] = [];
  const instance = new TerminalWorkSignalReader(
    () => 1_000,
    (mark) => marks.push(mark),
  );
  return { instance, marks };
}

const osc = (body: string) => `\u001b]133;${body}\u0007`;
const PROMPT = osc("A;bb=1");
const started = (marks: TerminalShellMark[]) =>
  marks.filter((mark) => mark.kind === "commandStarted");

describe("TerminalWorkSignalReader tagged marks", () => {
  it("reports prompts with the folder and the shell's own suggestion feature", () => {
    const { instance, marks } = reader();
    instance.receive(osc("A;bb=1;native=zsh-autosuggestions;cwd_url=/home/me/my%20app;cwd_full=1"));
    expect(marks).toEqual([
      { kind: "prompt", native: "zsh-autosuggestions", cwd: "/home/me/my app" },
    ]);
    expect(instance.bigbudMarked).toBe(true);
  });

  it("drops a cut folder and an invalid native name", () => {
    const { instance, marks } = reader();
    instance.receive(osc("A;bb=1;native=Bad%20Name;cwd_url=/home/me/cut"));
    expect(marks).toEqual([{ kind: "prompt" }]);
  });

  it("reports full commands exactly, keeping whitespace, and only with the full flag", () => {
    const { instance, marks } = reader();
    instance.receive(PROMPT + osc("C;bb=1;cmdline_url=echo%20%20two;cmdline_full=1"));
    instance.receive(osc("D;0") + PROMPT + osc("C;bb=1;cmdline_url=echo%20cut"));
    expect(started(marks)).toEqual([{ kind: "commandStarted", command: "echo  two" }]);
  });

  it("uses bash's history line, never its first simple command", () => {
    const { instance, marks } = reader();
    instance.receive(
      PROMPT +
        osc("C;bb=1;cmdline_url=git%20log;history_url=git%20log%20%7C%20head;history_full=1"),
    );
    instance.receive(PROMPT + osc("C;bb=1;cmdline_url=git%20log"));
    expect(started(marks)).toEqual([{ kind: "commandStarted", command: "git log | head" }]);
  });

  it("rejects decode errors, line breaks and control characters", () => {
    const { instance, marks } = reader();
    for (const value of ["bad%E9", "a%0Ab", "a%1Bb", "a%7Fb"])
      instance.receive(PROMPT + osc(`C;bb=1;cmdline_url=${value};cmdline_full=1`));
    expect(started(marks)).toEqual([]);
    expect(instance.bigbudMarked).toBe(true);
  });

  it("ignores untagged and foreign markers", () => {
    const { instance, marks } = reader();
    instance.receive(osc("A"));
    instance.receive(osc("A;cwd_url=/x;cwd_full=1"));
    instance.receive(osc("C;cmdline_url=ls;cmdline_full=1"));
    instance.receive(osc("C;bb=2;cmdline_url=ls;cmdline_full=1"));
    expect(marks).toEqual([]);
    expect(instance.bigbudMarked).toBe(false);
    expect(instance.shellIntegrationSeen).toBe(true);
  });

  it("parses a tagged marker split at every byte", () => {
    const body = osc("C;bb=1;cmdline_url=npm%20test;cmdline_full=1");
    for (let split = 1; split < body.length; split++) {
      const { instance, marks } = reader();
      instance.receive(PROMPT + body.slice(0, split));
      instance.receive(body.slice(split));
      expect(started(marks)).toEqual([{ kind: "commandStarted", command: "npm test" }]);
    }
  });

  it("trusts a command start only straight after a tagged prompt", () => {
    const { instance, marks } = reader();
    const forged = osc("C;bb=1;cmdline_url=rm%20-rf%20x;cmdline_full=1");
    // Output of a running command, a second start, and a start after an untagged prompt.
    instance.receive(PROMPT + osc("C;bb=1;cmdline_url=cat%20log;cmdline_full=1") + forged);
    instance.receive(osc("D;0") + forged + osc("A") + forged);
    expect(started(marks)).toEqual([{ kind: "commandStarted", command: "cat log" }]);
    // A finish between prompt and start also disarms it.
    instance.receive(PROMPT + osc("D;0") + forged);
    expect(started(marks)).toHaveLength(1);
  });

  it("ignores bodies over 4,096 bytes and keeps finished candidates unchanged", () => {
    const { instance, marks } = reader();
    instance.receive(osc(`C;bb=1;cmdline_url=${"a".repeat(4100)};cmdline_full=1`));
    expect(marks).toEqual([]);
    instance.receive(osc("C;bb=1;cmdline_url=npm%20test;cmdline_full=1"));
    expect(instance.receive(osc("D;2"))).toEqual([
      { atMs: 1_000, command: "npm test", exitCode: 2, durationMs: 0, source: "shell-integration" },
    ]);
  });
});

describe("decodeCutTerminalValue", () => {
  it("drops an incomplete trailing UTF-8 sequence only", () => {
    expect(decodeCutTerminalValue("echo%20%C3%A9%C3")).toBe("echo é");
    expect(decodeCutTerminalValue("x%E2%82")).toBe("x");
    expect(decodeCutTerminalValue("ok")).toBe("ok");
    expect(decodeCutTerminalValue("bad%zz")).toBeUndefined();
    expect(decodeCutTerminalValue("%C3x")).toBeUndefined();
  });
});

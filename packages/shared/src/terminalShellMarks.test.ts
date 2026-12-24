import { describe, expect, it } from "vitest";
import { shellMarkParams, taggedShellMark } from "./terminalShellMarks.ts";

const mark = (body: string) => {
  const [kind = "", ...params] = body.split(";");
  return taggedShellMark(kind, shellMarkParams(params));
};

describe("taggedShellMark", () => {
  it("reads tagged prompts with the shell's own suggestion report and an uncut folder", () => {
    expect(mark("A;bb=1;native=zsh-autosuggestions;cwd_url=/a%20b;cwd_full=1")).toEqual({
      kind: "prompt",
      native: "zsh-autosuggestions",
      cwd: "/a b",
    });
    expect(mark("A;bb=1;native=none;cwd_url=/cut")).toEqual({ kind: "prompt", native: "none" });
    expect(mark("A;bb=1;native=Bad%20Name")).toEqual({ kind: "prompt" });
  });

  it("ignores untagged and foreign markers", () => {
    expect(mark("A")).toBeUndefined();
    expect(mark("A;bb=2;native=none")).toBeUndefined();
    expect(mark("C;cmdline_url=ls;cmdline_full=1")).toBeUndefined();
    expect(mark("D;0")).toBeUndefined();
  });

  it("takes only uncut commands, preferring bash's history line", () => {
    expect(mark("C;bb=1;cmdline_url=npm%20%20test;cmdline_full=1")).toEqual({
      kind: "commandStarted",
      command: "npm  test",
    });
    expect(mark("C;bb=1;cmdline_url=ls;history_url=ls%20-la;history_full=1")).toEqual({
      kind: "commandStarted",
      command: "ls -la",
    });
    expect(mark("C;bb=1;cmdline_url=cut")).toBeUndefined();
    expect(mark("C;bb=1;cmdline_url=%E0%A4;cmdline_full=1")).toBeUndefined();
    expect(mark("C;bb=1;cmdline_url=a%0Ab;cmdline_full=1")).toBeUndefined();
  });

  it("keeps the first of duplicate parameters", () => {
    expect(shellMarkParams(["bb=1", "bb=0", "novalue", "=x"]).get("bb")).toBe("1");
  });
});

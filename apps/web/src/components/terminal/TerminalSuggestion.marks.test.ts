import { TerminalShellMarkSequence } from "@bigbud/shared/terminalShellMarks";
import { describe, expect, it, vi } from "vitest";
import { attachSuggestionMarks, parseSuggestionMark } from "./TerminalSuggestion.marks";

/** Parses markers in order through one sequence, as one view does. */
function parser() {
  const sequence = new TerminalShellMarkSequence();
  return (body: string) => parseSuggestionMark(body, sequence);
}

describe("parseSuggestionMark", () => {
  it("reads tagged prompts and command starts, with the command only when uncut", () => {
    const parseSuggestionMark = parser();
    expect(parseSuggestionMark("A;bb=1;native=fish;cwd_url=/w;cwd_full=1")).toEqual({
      kind: "prompt",
      native: "fish",
      cwd: "/w",
    });
    expect(parseSuggestionMark("C;bb=1;cmdline_url=git%20st;cmdline_full=1")).toEqual({
      kind: "running",
      command: "git st",
    });
    parseSuggestionMark("A;bb=1");
    expect(parseSuggestionMark("C;bb=1;cmdline_url=cut")).toEqual({ kind: "running" });
  });

  it("trusts a command only straight after a tagged prompt with no start or finish since", () => {
    const parseSuggestionMark = parser();
    const forged = "C;bb=1;cmdline_url=rm%20-rf%20x;cmdline_full=1";
    expect(parseSuggestionMark(forged)).toEqual({ kind: "running" });
    parseSuggestionMark("A;bb=1;native=none");
    parseSuggestionMark("C;bb=1;cmdline_url=ls;cmdline_full=1");
    // Program output printing the same sequence while `ls` runs.
    expect(parseSuggestionMark(forged)).toEqual({ kind: "running" });
    parseSuggestionMark("A;bb=1");
    parseSuggestionMark("D;0");
    expect(parseSuggestionMark(forged)).toEqual({ kind: "running" });
  });

  it("reads restored host markers without a shell report", () => {
    const parseSuggestionMark = parser();
    expect(parseSuggestionMark("A;bb=1;restored=1;cwd_url=/w;cwd_full=1")).toEqual({
      kind: "prompt",
      cwd: "/w",
      restored: true,
    });
    expect(parseSuggestionMark("A;bb=1;restored=1;native=fish")).toEqual({
      kind: "prompt",
      restored: true,
    });
    expect(parseSuggestionMark("C;bb=1")).toEqual({ kind: "running" });
  });

  it("ignores untagged, foreign and oversized markers but reads every D", () => {
    const parseSuggestionMark = parser();
    expect(parseSuggestionMark("A")).toBeUndefined();
    expect(parseSuggestionMark("C;cmdline_url=ls")).toBeUndefined();
    expect(parseSuggestionMark("B")).toBeUndefined();
    expect(parseSuggestionMark(`A;bb=1;cwd_url=${"a".repeat(5000)}`)).toBeUndefined();
    expect(parseSuggestionMark("D;0")).toEqual({ kind: "finished" });
  });

  it("observes without consuming the sequence", () => {
    let handler: ((body: string) => boolean) | undefined;
    const onMark = vi.fn();
    attachSuggestionMarks(
      {
        parser: {
          registerOscHandler: (_id: number, next: (body: string) => boolean) => {
            handler = next;
            return { dispose: vi.fn() };
          },
        },
      } as never,
      onMark,
    );
    expect(handler?.("A;bb=1;native=none")).toBe(false);
    expect(onMark).toHaveBeenCalledWith({ kind: "prompt", native: "none" });
  });
});

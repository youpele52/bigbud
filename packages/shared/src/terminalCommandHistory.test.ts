import { describe, expect, it } from "vitest";
import { TERMINAL_COMMAND_MAX_CHARS } from "@bigbud/contracts/workspace/terminal.commandSuggestions.ts";

import {
  isEligibleTerminalCommand,
  isTerminalCommandHistoryEnabled,
} from "./terminalCommandHistory";

describe("isEligibleTerminalCommand", () => {
  it.each([
    ["a plain command", "git push origin main"],
    ["a single character", "l"],
    ["the longest allowed line", "x".repeat(TERMINAL_COMMAND_MAX_CHARS)],
    ["an ordinary assignment", "export PATH=/usr/bin"],
    ["a commit message about tokens", 'git commit -m "fix token parsing"'],
    ["non-ASCII text", 'echo "héllo wörld"'],
  ])("accepts %s", (_name, text) => {
    expect(isEligibleTerminalCommand(text)).toBe(true);
  });

  it.each([
    ["an empty line", ""],
    ["a line that is too long", "x".repeat(TERMINAL_COMMAND_MAX_CHARS + 1)],
    ["a line feed", "ls\nrm -rf /"],
    ["a carriage return", "ls\r"],
    ["a tab", "ls\t-la"],
    ["an escape", "ls \u001b[A"],
    ["DEL", "ls\u007f"],
    ["a C1 control", "ls\u0085"],
    ["a leading space", " ls -la"],
    ["a secret", "export GITHUB_TOKEN=ghp_abcdefghijklmnop"],
  ])("rejects %s", (_name, text) => {
    expect(isEligibleTerminalCommand(text)).toBe(false);
  });
});

describe("isTerminalCommandHistoryEnabled", () => {
  it("is on unless the setting is explicitly off, as the contract defaults it", () => {
    expect(isTerminalCommandHistoryEnabled(undefined)).toBe(true);
    expect(isTerminalCommandHistoryEnabled({})).toBe(true);
    expect(isTerminalCommandHistoryEnabled({ terminalCommandHistorySuggestions: true })).toBe(true);
    expect(isTerminalCommandHistoryEnabled({ terminalCommandHistorySuggestions: false })).toBe(
      false,
    );
  });
});

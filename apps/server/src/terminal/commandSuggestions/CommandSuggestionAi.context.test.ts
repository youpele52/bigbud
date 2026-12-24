import { describe, expect, it } from "vitest";

import type { TerminalCommandContext } from "../Services/Manager.ts";
import {
  buildCommandSuggestionContext,
  terminalOsFamily,
  terminalShellKind,
} from "./CommandSuggestionAi.context.ts";
import { commandSuggestionSuffix } from "./CommandSuggestionAi.validate.ts";
import { BoundedTtlCache } from "./CommandSuggestionAi.cache.ts";

const pane: TerminalCommandContext = {
  scope: "local",
  generation: "g:1",
  marked: true,
  executionTargetKind: "local",
  cwd: "/home/me/app",
  shellLabel: "/bin/zsh",
};

describe("command suggestion context", () => {
  it("sends the line, folder, shell, OS and redacted commands, never anything else", () => {
    const context = buildCommandSuggestionContext({
      line: "git chec",
      pane,
      recentCommands: ["export API_TOKEN=abc", "npm test"],
      platform: "darwin",
    });
    expect(context).toEqual({
      line: "git chec",
      folder: "/home/me/app",
      recentCommands: ["export API_TOKEN=[redacted]", "npm test"],
      shell: "zsh",
      os: "macos",
    });
  });

  it("skips a line that redaction would change, and omits an unknown folder", () => {
    expect(
      buildCommandSuggestionContext({ line: "export A=1 && ls", pane, recentCommands: [] }),
    ).toBeUndefined();
    const { cwd: _cwd, ...noFolder } = pane;
    expect(
      buildCommandSuggestionContext({ line: "ls -l", pane: noFolder, recentCommands: [] }),
    ).not.toHaveProperty("folder");
  });

  it("names shells and OS families, unknown when it cannot tell", () => {
    expect(terminalShellKind("pwsh.exe -NoLogo")).toBe("pwsh");
    expect(terminalShellKind("C:\\Windows\\System32\\cmd.exe")).toBe("cmd");
    expect(terminalShellKind("fish")).toBe("fish");
    expect(terminalShellKind("my-shell")).toBe("unknown");
    expect(terminalShellKind(undefined)).toBe("unknown");
    expect(terminalOsFamily("local", "linux")).toBe("linux");
    expect(terminalOsFamily("local", "win32")).toBe("windows");
    expect(terminalOsFamily("wsl", "win32")).toBe("linux");
    expect(terminalOsFamily("direct-ssh", "darwin")).toBe("unknown");
    expect(terminalOsFamily("remote-agent", "darwin")).toBe("unknown");
  });
});

describe("command suggestion output check", () => {
  it("returns only what the model added to the exact line", () => {
    expect(commandSuggestionSuffix("git chec", "git checkout main")).toBe("kout main");
  });

  it("refuses anything that is not a safe one-line extension", () => {
    for (const command of [
      "git chec",
      "git status",
      "git chec\nrm -rf ~",
      "git chec   ",
      "git chec --token [redacted]",
      "git chec ghp_abcdefghijkl",
      `git chec${"x".repeat(513)}`,
    ])
      expect(commandSuggestionSuffix("git chec", command)).toBeNull();
  });
});

describe("bounded cache", () => {
  it("evicts the least recently used entry and expires old ones", () => {
    let now = 0;
    const cache = new BoundedTtlCache<string | null>(2, 100, () => now);
    cache.set("a", "1");
    cache.set("b", null);
    expect(cache.get("a")?.value).toBe("1");
    cache.set("c", "3");
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("c")?.value).toBe("3");
    now = 200;
    expect(cache.get("a")).toBeUndefined();
    expect(cache.size).toBe(1);
  });
});

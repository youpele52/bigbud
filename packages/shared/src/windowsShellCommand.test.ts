import { describe, expect, it } from "vitest";

import { escapeCmdArgument, toShellSafeCommand } from "./windowsShellCommand.ts";

describe("escapeCmdArgument", () => {
  it("quotes and caret-escapes plain words", () => {
    expect(escapeCmdArgument("codex")).toBe('^"codex^"');
  });

  it("keeps spaces and cmd metacharacters literal", () => {
    expect(escapeCmdArgument("C:\\Program Files\\a&b.cmd")).toBe(
      '^"C:\\Program^ Files\\a^&b.cmd^"',
    );
    expect(escapeCmdArgument("50%|done")).toBe('^"50^%^|done^"');
  });

  it("escapes embedded quotes and trailing backslashes for CommandLineToArgvW", () => {
    expect(escapeCmdArgument('say "hi"')).toBe('^"say^ \\^"hi\\^"^"');
    expect(escapeCmdArgument("C:\\dir\\")).toBe('^"C:\\dir\\\\^"');
  });
});

describe("toShellSafeCommand", () => {
  it("passes arguments through without a shell when not requested", () => {
    expect(toShellSafeCommand("claude", ["--version"], false)).toEqual({
      command: "claude",
      args: ["--version"],
      shell: false,
    });
  });

  it("folds arguments into one escaped command line for cmd.exe", () => {
    expect(toShellSafeCommand("npm", ["pack", "--pack-destination", "C:\\out dir"], true)).toEqual({
      command: 'npm ^"pack^" ^"--pack-destination^" ^"C:\\out^ dir^"',
      args: [],
      shell: true,
    });
  });
  it("quotes a command name only when it needs quoting", () => {
    expect(toShellSafeCommand("C:\\Program Files\\npm.cmd", ["ci"], true).command).toBe(
      '^"C:\\Program^ Files\\npm.cmd^" ^"ci^"',
    );
    expect(toShellSafeCommand("a&b", [], true).command).toBe('^"a^&b^"');
  });
});

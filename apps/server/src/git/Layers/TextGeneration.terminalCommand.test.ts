import { describe, expect, it } from "vitest";

import { unwrapTerminalCommand } from "./TextGeneration.terminalCommand.ts";

describe("unwrapTerminalCommand", () => {
  it("takes the inner command when a model wraps the whole answer in the field", () => {
    // Claude Haiku 4.5, seen in manual check M9.
    expect(unwrapTerminalCommand('{"command": "tar -czf backup.tar.gz ."}')).toBe(
      "tar -czf backup.tar.gz .",
    );
    expect(unwrapTerminalCommand(' {"command":"ls -la"} ')).toBe("ls -la");
  });

  it("leaves real commands and other shapes alone", () => {
    expect(unwrapTerminalCommand("git status")).toBe("git status");
    expect(unwrapTerminalCommand("{ echo a; echo b; }")).toBe("{ echo a; echo b; }");
    expect(unwrapTerminalCommand('{"cmd":"ls"}')).toBe('{"cmd":"ls"}');
    expect(unwrapTerminalCommand('{"command":7}')).toBe('{"command":7}');
    // Only one level: a nested wrapper stays wrapped and fails validation later.
    expect(unwrapTerminalCommand('{"command":"{\\"command\\":\\"ls\\"}"}')).toBe(
      '{"command":"ls"}',
    );
  });
});

import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, it } from "vitest";

/**
 * Review round 3 (finding 9): internal words ("proof terminal", "proof PTY", "SSH owner",
 * "legacy shell", "fixture binding", "native SSH") reached users through terminal and shell
 * errors. Every string these user-facing modules can throw or return is checked here.
 */
const USER_FACING = [
  "sshOwnerPickerProof.terminalAdapter.ts",
  "sshOwnerPickerProof.terminalAdapter.types.ts",
  "sshOwnerPickerProof.terminalAdapter.binding.ts",
  "sshOwnerPickerProof.terminalAdapter.dispatch.ts",
  "sshOwnerPickerProof.terminalAdapter.queue.ts",
  "sshOwnerPickerProof.terminalAdapter.replay.ts",
  "sshOwnerProductionTerminal.ts",
  "sshOwnerProductionTerminal.lazy.ts",
  "sshShellRunner.owner.ts",
  "sshShellRunner.production.ts",
  "../terminal-host/localTerminalHost.directSsh.owner.ts",
  "../terminal-host/localTerminalHost.directSsh.owner.lifecycle.ts",
  "../terminal/Services/PTY.ts",
];
const INTERNAL =
  /proof (terminal|pty|owner)|ssh owner|legacy shell|fixture binding|native ssh|production ssh owner/iu;
/** String and template literals, without comments. */
const literals = (source: string) =>
  source
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/^\s*\/\/.*$/gmu, "")
    .match(/"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/gu) ?? [];

it("no user-facing SSH terminal or shell message names an internal component", () => {
  const leaks = USER_FACING.flatMap((file) =>
    literals(readFileSync(path.join(import.meta.dirname, file), "utf8"))
      .filter((literal) => INTERNAL.test(literal))
      .map((literal) => `${file}: ${literal.slice(0, 80)}`),
  );
  expect(leaks).toEqual([]);
});

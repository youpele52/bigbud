import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { TerminalSessionSnapshot } from "./terminal";

describe("terminal recovery replacement snapshot", () => {
  it("round-trips the distinct pane's source identity and unsafe-reattach reason", () => {
    const snapshot = {
      recoveryReplacement: {
        originalTerminalId: "terminal-original",
        reason: "unsafe-reattach",
      },
      threadId: "thread",
      terminalId: "terminal-ssh-recovery-0123456789abcdef0123456789abcdef",
      executionTargetId: "ssh:host=fixture&transport=direct-ssh",
      dropPathMode: "posix",
      cwd: "/workspace",
      worktreePath: null,
      status: "running",
      pid: 7,
      runtimeGeneration: "generation",
      runtimeEnv: {},
      history: "",
      exitCode: null,
      exitSignal: null,
      updatedAt: "2026-12-03T00:00:00.000Z",
    } as const;

    const decoded = Schema.decodeUnknownSync(TerminalSessionSnapshot)(snapshot);
    expect(decoded.recoveryReplacement).toEqual(snapshot.recoveryReplacement);
  });
});

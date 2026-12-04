import {
  GitCommandError,
  GitExecutionTargetError,
} from "@bigbud/contracts/workspace/git.errors.ts";
import { TerminalExecutionTargetError } from "@bigbud/contracts/workspace/terminal.ts";
import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { attachSshInfo } from "./sshErrorDetails.attach.ts";
import {
  buildSshKeyPassphraseRequiredMessage,
  SshTargetAuthRequiredError,
} from "./sshTargetUnavailable.ts";

const TARGET = "ssh:host=devbox&user=alice";
const prompt = () =>
  new SshTargetAuthRequiredError(
    TARGET,
    "ssh-key-passphrase",
    buildSshKeyPassphraseRequiredMessage(),
    { target: TARGET, keyPath: "/home/alice/.ssh/id" },
  );

describe("attachSshInfo at the RPC boundary", () => {
  it("adds the cause chain's SSH payload to an SSH-capable error, encoded for the client", () => {
    const error = attachSshInfo(
      new GitCommandError({
        operation: "status",
        command: "direct workspace Git",
        cwd: "/srv/app",
        detail: "The direct workspace Git owner could not complete the request.",
        cause: prompt(),
      }),
    );
    expect(error.ssh).toEqual({
      reason: "auth-required",
      authMode: "ssh-key-passphrase",
      details: { target: TARGET, keyPath: "/home/alice/.ssh/id" },
    });
    const encoded = Schema.encodeSync(GitCommandError)(error) as { ssh?: unknown };
    expect(encoded.ssh).toEqual(error.ssh);
    // The message (what a trace records) is unchanged and value-free.
    expect(error.message).not.toMatch(/devbox|alice|\.ssh/u);
  });

  it("names the error's own target and skips non-SSH, unknown and already-carrying errors", () => {
    const terminal = attachSshInfo(
      new TerminalExecutionTargetError({
        threadId: "t",
        terminalId: "1",
        executionTargetId: TARGET,
        detail: "The SSH connection failed.",
        cause: new Error("ssh: connect to host devbox port 22: Connection refused"),
      }),
    );
    expect(terminal.ssh).toMatchObject({ reason: "unreachable", details: { target: TARGET } });
    const plain = new GitCommandError({
      operation: "status",
      command: "git status",
      cwd: "/srv/app",
      detail: "not a git repository",
      cause: new Error("fatal: not a git repository"),
    });
    expect(attachSshInfo(plain).ssh).toBeUndefined();
    const other = new Error("x");
    expect(attachSshInfo(other)).toBe(other);
    expect(attachSshInfo("text")).toBe("text");
  });

  it("keeps the Git target id out of the message", () => {
    const error = new GitExecutionTargetError({
      operation: "status",
      executionTargetId: TARGET,
      detail: "This SSH host is unavailable.",
    });
    expect(error.message).not.toContain("devbox");
  });
});

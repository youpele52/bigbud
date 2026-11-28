import { SSH_ERROR_DETAILS_RAW_MAX_LENGTH } from "@bigbud/contracts/server/server.sshErrorDetails.ts";
import { sanitizeSshRawOutput } from "@bigbud/shared/sshRawOutput";
import { describe, expect, it } from "vitest";

import {
  SSH_RAW_FAILURE_MESSAGE,
  SSH_UNREACHABLE_MESSAGE,
  splitRawSshOutput,
  sshErrorInfoOf,
  sshRpcFailure,
} from "./sshErrorDetails.ts";
import {
  buildSshKeyPassphraseRequiredMessage,
  SshTargetAuthRequiredError,
} from "./sshTargetUnavailable.ts";

const RAW = "ssh: connect to host devbox.example port 2222: Connection refused";

describe("SSH error details", () => {
  it("moves OpenSSH output out of the message into raw", () => {
    expect(splitRawSshOutput(RAW)).toEqual({ message: SSH_UNREACHABLE_MESSAGE, raw: RAW });
    expect(splitRawSshOutput(`Could not reserve the folder on this SSH host: ${RAW}`)).toEqual({
      message: "Could not reserve the folder on this SSH host.",
      raw: RAW,
    });
    expect(splitRawSshOutput("Host key verification failed.")).toEqual({
      message: SSH_RAW_FAILURE_MESSAGE,
      raw: "Host key verification failed.",
    });
    expect(splitRawSshOutput("The folder is unavailable.")).toEqual({
      message: "The folder is unavailable.",
    });
  });

  it("strips control characters and bounds raw output", () => {
    expect(sanitizeSshRawOutput("\u001b[31mssh: refused\u001b[0m\r\n\u0007next\tline")).toBe(
      "ssh: refused\nnext\tline",
    );
    expect(sanitizeSshRawOutput(" \u0000 ")).toBeUndefined();
    const long = sanitizeSshRawOutput(`ssh: ${"x".repeat(10_000)}`)!;
    expect(long.length).toBe(SSH_ERROR_DETAILS_RAW_MAX_LENGTH);
    expect(long.endsWith("…")).toBe(true);
  });

  it("carries a prompt's typed reason and details, never in the message", () => {
    const prompt = new SshTargetAuthRequiredError(
      "ssh:host=devbox.example&user=alice",
      "ssh-key-passphrase",
      buildSshKeyPassphraseRequiredMessage(),
      { target: "ssh:host=devbox.example&user=alice", keyPath: "/Users/alice/.ssh/id_ed25519" },
    );
    const wrapped = new Error("Failed to verify SSH execution target.", { cause: prompt });
    expect(sshErrorInfoOf(wrapped)).toEqual({
      reason: "auth-required",
      authMode: "ssh-key-passphrase",
      details: {
        target: "ssh:host=devbox.example&user=alice",
        keyPath: "/Users/alice/.ssh/id_ed25519",
      },
    });
    const failure = sshRpcFailure(prompt, "fallback");
    expect(failure.message).toBe(buildSshKeyPassphraseRequiredMessage());
    expect(failure.message).not.toMatch(/devbox|alice|id_ed25519/u);
  });

  it("classifies raw unreachable output and names the target only in details", () => {
    const failure = sshRpcFailure(new Error(RAW), "fallback", "ssh:devbox");
    expect(failure).toMatchObject({
      message: SSH_UNREACHABLE_MESSAGE,
      ssh: { reason: "unreachable", details: { target: "ssh:devbox", raw: RAW } },
    });
    // The kept cause no longer carries the raw output (traces print the cause chain).
    expect((failure.cause as Error).message).toBe(SSH_UNREACHABLE_MESSAGE);
    const plain = new Error("Remote agent is not installed.");
    expect(sshRpcFailure(plain, "x")).toEqual({ message: plain.message, cause: plain });
    expect(sshRpcFailure("not an error", "Failed to list remote folders.")).toEqual({
      message: "Failed to list remote folders.",
      cause: "not an error",
    });
  });
});

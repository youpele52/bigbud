import { Cause } from "effect";
import { describe, expect, it } from "vitest";

import { ProviderAdapterProcessError } from "../../provider/Errors.ts";
import { ownerFailure } from "../../ssh/sshOwnerOperation.errors.ts";
import { SshOwnerClientOwnerError } from "../../ssh/sshOwnerClient.codec.wire.ts";
import { RemoteTargetDisconnectedError } from "../../ssh/sshTargetDisconnects.ts";
import {
  buildSshHostTrustRequiredMessage,
  buildSshKeyPassphraseRequiredMessage,
  buildSshPasswordRequiredMessage,
  SshTargetAuthRequiredError,
} from "../../ssh/sshTargetUnavailable.ts";
import { classifyTurnStartFailure } from "./ProviderTurnFailureClassification.ts";
import { describeRemoteTargetTurnStartFailure } from "./ProviderTurnFailureClassification.remoteTarget.ts";

const TARGET = "ssh:host=ice-2-kg&auth=password";
const processError = (detail: string, cause?: unknown) =>
  new ProviderAdapterProcessError({
    provider: "codex",
    threadId: "thread-1",
    detail,
    ...(cause !== undefined ? { cause } : {}),
  });

describe("remote-target turn-start classification", () => {
  it("a process error wrapping an SSH auth-required error is auth-or-quota, not session-dead", () => {
    const error = processError(
      "Failed to prepare Codex remote workspace bridge.",
      new SshTargetAuthRequiredError(TARGET, "password", buildSshPasswordRequiredMessage()),
    );
    expect(classifyTurnStartFailure(error)).toBe("auth-or-quota");
    expect(classifyTurnStartFailure(Cause.fail(error))).toBe("auth-or-quota");
    expect(describeRemoteTargetTurnStartFailure(Cause.fail(error))).toEqual({
      reason: "auth-required",
      executionTargetId: TARGET,
      authMode: "password",
    });
  });

  it("a process error wrapping a user Disconnect is unknown", () => {
    const error = processError("x", new RemoteTargetDisconnectedError(TARGET));
    expect(classifyTurnStartFailure(error)).toBe("unknown");
  });

  it.each([
    [buildSshPasswordRequiredMessage(), "auth-or-quota"],
    ["SSH key '~/.ssh/id' requires a passphrase. Load it into ssh-agent.", "auth-or-quota"],
    ['SSH host trust is required: {"challengeId":"c"}', "auth-or-quota"],
    [buildSshKeyPassphraseRequiredMessage(), "auth-or-quota"],
    [buildSshHostTrustRequiredMessage(), "auth-or-quota"],
    ["Remote workspace is disconnected. Connect it to continue.", "unknown"],
    ["ssh: connect to host box port 22: Operation timed out", "unknown"],
  ])("message-only fallback: %s", (detail, expected) => {
    expect(classifyTurnStartFailure(processError(detail))).toBe(expected);
  });

  it("a plain ECONNRESET process error is still session-dead", () => {
    expect(classifyTurnStartFailure(processError("read ECONNRESET"))).toBe("session-dead");
    expect(describeRemoteTargetTurnStartFailure(processError("read ECONNRESET"))).toBeUndefined();
  });

  // A failed SSH owner request (the workspace bridge at session start) is the connection's
  // failure, not a dead provider session: never "cannot be resumed" / fork-only.
  it.each(["workspacePathDenied", "invalidOperands", "operationDenied", "ownerBusy"] as const)(
    "a process error wrapping the SSH owner refusal %s is unknown, not session-dead",
    (code) => {
      const error = processError("bridge failed", new SshOwnerClientOwnerError(code));
      expect(classifyTurnStartFailure(error)).toBe("unknown");
      expect(classifyTurnStartFailure(error, { dispatched: true })).toBe("unknown");
      expect(classifyTurnStartFailure(processError("x", ownerFailure(error.cause)))).toBe(
        "unknown",
      );
    },
  );

  it("maps SSH owner transport loss and Disconnect to the remote-target marker", () => {
    expect(
      describeRemoteTargetTurnStartFailure(
        processError("x", new SshOwnerClientOwnerError("transportLost")),
      ),
    ).toEqual({ reason: "unreachable" });
    expect(
      describeRemoteTargetTurnStartFailure(
        processError("x", ownerFailure(new SshOwnerClientOwnerError("targetDisconnected"))),
      ),
    ).toEqual({ reason: "disconnected" });
    for (const code of ["connectionTimedOut", "connectionLostNotRetried"] as const)
      expect(
        describeRemoteTargetTurnStartFailure(processError("x", new SshOwnerClientOwnerError(code))),
      ).toEqual({ reason: "unreachable" });
  });

  it("stores the failure's SSH specifics on the marker, never a challenge", () => {
    const error = processError(
      "Failed to prepare Codex remote workspace bridge.",
      new SshTargetAuthRequiredError(
        TARGET,
        "ssh-key-passphrase",
        buildSshKeyPassphraseRequiredMessage(),
        { target: TARGET, keyPath: "/home/u/.ssh/id_ed25519" },
      ),
    );
    expect(describeRemoteTargetTurnStartFailure(Cause.fail(error))).toEqual({
      reason: "auth-required",
      executionTargetId: TARGET,
      authMode: "ssh-key-passphrase",
      details: { keyPath: "/home/u/.ssh/id_ed25519" },
    });
    const trust = processError(
      "x",
      new SshTargetAuthRequiredError(TARGET, "host-trust", buildSshHostTrustRequiredMessage(), {
        target: TARGET,
        hostTrust: { challengeId: "c", host: "h", keyType: "ED25519", fingerprint: "SHA256:f" },
      }),
    );
    expect(describeRemoteTargetTurnStartFailure(trust)?.details).toBeUndefined();
  });
});

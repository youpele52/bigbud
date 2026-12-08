import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { ExecutionTargetId } from "@bigbud/contracts/core/baseSchemas";

import {
  buildSshHostTrustRequiredMessage,
  SSH_HOST_TRUST_REQUIRED_MESSAGE,
  SshTargetAuthRequiredError,
} from "../ssh/sshTargetUnavailable.ts";

const unlock = vi.hoisted(() => ({ refusal: undefined as unknown }));
vi.mock("../ssh/sshOwnerProductionPicker.ts", () => ({
  unlockProductionSshCredential: async () => Promise.reject(unlock.refusal),
  verifyProductionTarget: async () => Promise.reject(new Error("unused")),
}));

import { unlockSshKeyEffect, unlockSshPasswordEffect } from "./wsExecutionTargetVerification.ts";
import { keyboardInteractiveFailure } from "./wsSshKeyboardInteractive.ts";

const executionTargetId = ExecutionTargetId.makeUnsafe("ssh:host=box&auth=password");
const hostTrust = {
  challengeId: "rust-owner:x",
  host: "box",
  keyType: "ED25519",
  fingerprint: "SHA256:abc123",
};
const trustPrompt = () =>
  new SshTargetAuthRequiredError(
    executionTargetId,
    "host-trust",
    buildSshHostTrustRequiredMessage(),
    { target: executionTargetId, hostTrust },
  );
const expectedSsh = {
  reason: "auth-required",
  authMode: "host-trust",
  details: { target: executionTargetId, hostTrust },
};

describe("sign-in RPCs on a host whose key is not trusted yet", () => {
  it("a keyboard-interactive step carries the host-trust challenge", () => {
    const failure = keyboardInteractiveFailure(trustPrompt(), executionTargetId);
    expect(failure.message).toBe(SSH_HOST_TRUST_REQUIRED_MESSAGE);
    expect(failure.reason).toBe("unavailable");
    expect(failure.ssh).toEqual(expectedSsh);
    // A refused answer keeps its own reason and carries no challenge.
    const rejected = keyboardInteractiveFailure(
      Object.assign(new Error("owner refusal"), { code: "credentialRejected" }),
      executionTargetId,
    );
    expect(rejected.reason).toBe("rejected");
    expect(rejected.ssh).toBeUndefined();
  });

  it("the password and passphrase unlocks carry the host-trust challenge", async () => {
    unlock.refusal = trustPrompt();
    const password = await Effect.runPromise(
      unlockSshPasswordEffect({ executionTargetId, password: "pw" }).pipe(Effect.flip),
    );
    expect(password.message).toBe(SSH_HOST_TRUST_REQUIRED_MESSAGE);
    expect(password.ssh).toEqual(expectedSsh);
    const key = await Effect.runPromise(
      unlockSshKeyEffect({ executionTargetId, passphrase: "pp" }).pipe(Effect.flip),
    );
    expect(key.ssh).toEqual(expectedSsh);
  });

  it("a wrong password stays a plain re-prompt", async () => {
    unlock.refusal = Object.assign(new Error("owner refusal"), { code: "credentialRejected" });
    const password = await Effect.runPromise(
      unlockSshPasswordEffect({ executionTargetId, password: "pw" }).pipe(Effect.flip),
    );
    expect(password.message).toBe("Incorrect password for this SSH host.");
    expect(password.ssh).toBeUndefined();
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";

import { credentialPromptFor } from "./sshOwnerClient.client.credentialPrompt.ts";
import type { SshOwnerClientOperation } from "./sshOwnerClient.codec.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import { resetHostTrustChallengesForTest } from "./sshOwnerHostTrustChallenge.ts";
import {
  SSH_HOST_TRUST_REQUIRED_MESSAGE,
  SshTargetAuthRequiredError,
} from "./sshTargetUnavailable.ts";

const verified = { state: "verified", keyType: "ED25519", fingerprint: "SHA256:ok" } as const;
const unknownHost = {
  state: "approvalRequired",
  challenge: Uint8Array.of(7, 7, 7),
  keyType: "ED25519",
  fingerprint: "SHA256:abc123",
} as const;

/** An owner whose `inspectTrust` and `inspectCredential` answer as given. */
const owner = (trust: object, credential: object) =>
  vi.fn(async (operation: SshOwnerClientOperation) =>
    operation.kind === "inspectTrust"
      ? ({ kind: "trust", value: trust } as never)
      : ({ kind: "credentialState", value: credential } as never),
  );
const shell = { kind: "credentialLock" } as const;
const password = { credential: "password", unlocked: false, attemptsRemaining: 3 };

afterEach(() => resetHostTrustChallengesForTest());

describe("credential prompt for any bound-target verb", () => {
  it("turns credentialRequired straight into the typed password prompt", async () => {
    const inspect = owner(unknownHost, password);
    const error = await credentialPromptFor(
      new SshOwnerClientOwnerError("credentialRequired"),
      shell,
      "ssh:host=h&auth=password",
      inspect,
    );
    expect(error).toBeInstanceOf(SshTargetAuthRequiredError);
    expect((error as SshTargetAuthRequiredError).authMode).toBe("password");
    // Value-free text; the target is a structured detail.
    expect((error as SshTargetAuthRequiredError).message).toBe(
      "SSH password is required for this SSH host. Re-enter it before using this target.",
    );
    expect((error as SshTargetAuthRequiredError).details).toEqual({
      target: "ssh:host=h&auth=password",
    });
    // The owner answers trustRequired while the host has no pin: no key scan here, only the
    // credential kind.
    expect(inspect.mock.calls.map(([operation]) => operation.kind)).toEqual(["inspectCredential"]);
  });

  it("carries the encrypted identity as a detail for a passphrase and keeps other errors", async () => {
    const passphrase = await credentialPromptFor(
      new SshOwnerClientOwnerError("credentialRequired"),
      shell,
      "box",
      owner(verified, { ...password, credential: "keyPassphrase", identity: "/k" }),
    );
    expect((passphrase as SshTargetAuthRequiredError).authMode).toBe("ssh-key-passphrase");
    expect((passphrase as SshTargetAuthRequiredError).executionTargetId).toBe("ssh:box");
    expect((passphrase as SshTargetAuthRequiredError).message).not.toContain("/k");
    expect((passphrase as SshTargetAuthRequiredError).details).toEqual({
      target: "ssh:box",
      keyPath: "/k",
    });
    const other = new SshOwnerClientOwnerError("transportLost");
    const inspect = vi.fn();
    expect(await credentialPromptFor(other, shell, "box", inspect)).toBe(other);
    expect(inspect).not.toHaveBeenCalled();
  });

  it("turns trustRequired into the host-trust prompt with its challenge", async () => {
    const error = await credentialPromptFor(
      new SshOwnerClientOwnerError("trustRequired"),
      { kind: "listFolders" } as never,
      "ssh:box",
      owner(unknownHost, password),
    );
    expect(error).toBeInstanceOf(SshTargetAuthRequiredError);
    const prompt = error as SshTargetAuthRequiredError;
    expect(prompt.authMode).toBe("host-trust");
    expect(prompt.message).toBe(SSH_HOST_TRUST_REQUIRED_MESSAGE);
    expect(prompt.details?.hostTrust).toMatchObject({
      challengeId: expect.stringMatching(/^rust-owner:/),
      host: "ssh:box",
      keyType: "ED25519",
      fingerprint: "SHA256:abc123",
    });
  });

  it("asks to trust an unknown password host with one inspection, never its credential", async () => {
    const inspect = owner(unknownHost, password);
    const error = await credentialPromptFor(
      new SshOwnerClientOwnerError("trustRequired"),
      shell,
      "ssh:box",
      inspect,
    );
    expect((error as SshTargetAuthRequiredError).authMode).toBe("host-trust");
    expect(inspect.mock.calls.map(([operation]) => operation.kind)).toEqual(["inspectTrust"]);
  });

  it("names a jump route's hop and reuses a fresh challenge instead of inspecting again", async () => {
    const hop = { ...unknownHost, jumpLeg: 1, jumpLegs: 2, jumpHost: "bastion" };
    const inspect = owner(hop, password);
    const refusal = () => new SshOwnerClientOwnerError("trustRequired");
    const first = (await credentialPromptFor(refusal(), shell, "ssh:box", inspect)) as never;
    expect((first as SshTargetAuthRequiredError).details?.hostTrust).toMatchObject({
      host: "bastion",
      jumpLeg: 1,
      jumpLegs: 2,
    });
    // A second caller gets the same prompt: a new inspection would revoke the owner's challenge.
    expect(await credentialPromptFor(refusal(), shell, "ssh:box", inspect)).toBe(first);
    expect(inspect).toHaveBeenCalledOnce();
  });

  it("keeps trustRequired on a verified host and never inspects from a trust verb", async () => {
    const refused = new SshOwnerClientOwnerError("trustRequired");
    expect(await credentialPromptFor(refused, shell, "ssh:box", owner(verified, password))).toBe(
      refused,
    );
    const inspect = owner(unknownHost, password);
    expect(await credentialPromptFor(refused, { kind: "inspectTrust" }, "ssh:box", inspect)).toBe(
      refused,
    );
    expect(inspect).not.toHaveBeenCalled();
    // A failed inspection leaves the caller's own error, never a guessed prompt.
    const failing = vi.fn(async () =>
      Promise.reject(new SshOwnerClientOwnerError("transportLost")),
    );
    expect(await credentialPromptFor(refused, shell, "ssh:box", failing)).toBe(refused);
  });
});

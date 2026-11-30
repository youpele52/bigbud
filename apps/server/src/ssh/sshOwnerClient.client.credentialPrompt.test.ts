import { describe, expect, it, vi } from "vitest";

import { credentialPromptFor } from "./sshOwnerClient.client.credentialPrompt.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import { SshTargetAuthRequiredError } from "./sshTargetUnavailable.ts";

const state = (value: object) => async () => ({ kind: "credentialState", value }) as never;
const shell = { kind: "credentialLock" } as const;

describe("credential prompt for any bound-target verb", () => {
  it("turns credentialRequired into the typed password prompt", async () => {
    const error = await credentialPromptFor(
      new SshOwnerClientOwnerError("credentialRequired"),
      shell,
      "ssh:host=h&auth=password",
      state({ credential: "password", unlocked: false, attemptsRemaining: 3 }),
    );
    expect(error).toBeInstanceOf(SshTargetAuthRequiredError);
    // Value-free text; the target is a structured detail.
    expect((error as SshTargetAuthRequiredError).message).toBe(
      "SSH password is required for this SSH host. Re-enter it before using this target.",
    );
    expect((error as SshTargetAuthRequiredError).details).toEqual({
      target: "ssh:host=h&auth=password",
    });
  });

  it("carries the encrypted identity as a detail for a passphrase and keeps other errors", async () => {
    const passphrase = await credentialPromptFor(
      new SshOwnerClientOwnerError("credentialRequired"),
      shell,
      "box",
      state({ credential: "keyPassphrase", unlocked: false, attemptsRemaining: 3, identity: "/k" }),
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
});

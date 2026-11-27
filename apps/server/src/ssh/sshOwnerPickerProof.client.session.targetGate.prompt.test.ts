import { setTimeout as delay } from "node:timers/promises";

import { expect, it } from "vitest";

import { makeTargetGate } from "./sshOwnerPickerProof.client.session.targetGate.ts";
import type { HandshakeAttempt } from "./sshOwnerPickerProof.client.session.targetGate.wait.ts";
import { SshTargetAuthRequiredError } from "./sshTargetUnavailable.ts";

/**
 * Found live on a Linux VM: after a password host dropped and came back, requests already past
 * the gate each got the owner's `credentialRequired`, and each carried its own prompt (5 for 6
 * requests). One caller carries the prompt; the others wait for the sign-in and then run.
 */
it("one prompt when requests already in flight meet a sign-in requirement", async () => {
  let signedIn = true;
  const prompt = new SshTargetAuthRequiredError("ssh:box", "password", "sign in");
  const gate = makeTargetGate({
    sleep: async () => undefined,
    handshake: async ({ onDispatch }: HandshakeAttempt) => {
      onDispatch();
      if (!signedIn) throw prompt;
    },
  });
  await gate.run("listFolders", async () => "warm");
  expect(gate.state()).toBe("connected");

  signedIn = false;
  const calls = Array.from({ length: 6 }, () =>
    gate
      .run("listFolders", async () => {
        if (!signedIn) throw prompt;
        return "ok";
      })
      .then(
        (value) => value,
        (error: unknown) => (error === prompt ? "prompt" : "other"),
      ),
  );
  await delay(5);
  expect(gate.state()).toBe("needsCredential");
  signedIn = true;
  await gate.run("credentialUnlockCommit", async () => ({
    kind: "credentialState",
    value: { unlocked: true },
  }));
  const results = await Promise.all(calls);
  expect(results.filter((result) => result === "prompt")).toHaveLength(1);
  expect(results.filter((result) => result === "ok")).toHaveLength(5);
  expect(gate.state()).toBe("connected");
});

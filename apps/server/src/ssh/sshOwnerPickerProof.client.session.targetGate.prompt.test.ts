import { setTimeout as delay } from "node:timers/promises";

import { expect, it, vi } from "vitest";

import { makeTargetGate } from "./sshOwnerPickerProof.client.session.targetGate.ts";
import type { TargetGateChange } from "./sshOwnerPickerProof.client.session.targetGate.types.ts";
import type { HandshakeAttempt } from "./sshOwnerPickerProof.client.session.targetGate.wait.ts";
import {
  buildSshKeyPassphraseRequiredMessage,
  SshTargetAuthRequiredError,
} from "./sshTargetUnavailable.ts";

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

it("publishes a prompt's value-free text with its structured details apart", async () => {
  const changes: TargetGateChange[] = [];
  const details = { target: "ssh:box", keyPath: "/home/u/.ssh/id_ed25519" };
  const prompt = new SshTargetAuthRequiredError(
    "ssh:box",
    "ssh-key-passphrase",
    buildSshKeyPassphraseRequiredMessage(),
    details,
  );
  const gate = makeTargetGate({
    sleep: async () => undefined,
    onChange: (change) => changes.push(change),
    handshake: async ({ onDispatch }: HandshakeAttempt) => {
      onDispatch();
      throw prompt;
    },
  });
  await gate.run("listFolders", async () => "never").catch(() => undefined);
  const needs = changes.find((change) => change.phase === "needsCredential");
  expect(needs?.prompt).toBe(buildSshKeyPassphraseRequiredMessage());
  expect(needs?.prompt).not.toContain("id_ed25519");
  expect(needs?.promptDetails).toEqual(details);
});

/**
 * Found live (dev, password host): a Verify issued while another caller's prompt was open waited
 * the full 60 s, then failed as "did not become ready in time". A user's waiter now re-opens a
 * stale prompt itself, so it gets the sign-in request after the re-arm time, never a timeout.
 */
it("a user waiter behind an unanswered prompt re-opens it once stale, not a timeout", async () => {
  vi.useFakeTimers();
  try {
    const prompt = new SshTargetAuthRequiredError("ssh:box", "password", "sign in");
    const gate = makeTargetGate({
      sleep: async () => undefined,
      handshake: async ({ onDispatch }: HandshakeAttempt) => {
        onDispatch();
        throw prompt;
      },
    });
    const first = gate.run("listFolders", async () => "x").catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(5);
    expect(await first).toBe(prompt);
    const waiter = gate.run("listFolders", async () => "x").catch((error: unknown) => error);
    let settled: unknown;
    void waiter.then((value) => (settled = value));
    await vi.advanceTimersByTimeAsync(19_000);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_100);
    expect(settled).toBe(prompt);
  } finally {
    vi.useRealTimers();
  }
});

import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, it, vi } from "vitest";

import {
  makeTargetGate,
  type TargetGateChange,
  type TargetGateOptions,
} from "./sshOwnerPickerProof.client.session.targetGate.ts";
import type { HandshakeAttempt } from "./sshOwnerPickerProof.client.session.targetGate.wait.ts";
import { PickerProofOwnerError } from "./sshOwnerPickerProof.codec.wire.ts";
import { SshTargetAuthRequiredError } from "./sshTargetUnavailable.ts";

const noSleep = async () => undefined;

function recording(options: TargetGateOptions = {}) {
  const changes: TargetGateChange[] = [];
  const gate = makeTargetGate({ sleep: noSleep, ...options, onChange: (c) => changes.push(c) });
  return { gate, changes, phases: () => changes.map((c) => c.phase) };
}

/** A handshake that reaches the pipe at once and settles as `outcome` says. */
const dispatched =
  (outcome: () => Promise<unknown>) =>
  ({ onDispatch }: HandshakeAttempt) => {
    onDispatch();
    return outcome();
  };

describe("per-target connection gate: handshake and buffering", () => {
  it("holds every caller, the first included, behind one dedicated handshake", async () => {
    let release!: () => void;
    const handshake = vi.fn(dispatched(() => new Promise<void>((resolve) => (release = resolve))));
    const { gate, phases } = recording({ handshake });
    const start = vi.fn(async () => "ok");
    const calls = Array.from({ length: 50 }, () => gate.run("proofWorkspaceGit", start));
    await delay(5);
    expect(start).not.toHaveBeenCalled();
    release();
    expect(await Promise.all(calls)).toEqual(Array(50).fill("ok"));
    expect(handshake).toHaveBeenCalledTimes(1);
    expect(phases()).toEqual(["connecting", "connected"]);
  });

  it("publishes connected when the handshake gets an ordinary refusal (the host answered)", async () => {
    const { gate, phases } = recording({
      handshake: dispatched(async () =>
        Promise.reject(new PickerProofOwnerError("listPathUnavailable")),
      ),
    });
    await expect(gate.run("listFolders", async () => "ok")).resolves.toBe("ok");
    expect(phases()).toEqual(["connecting", "connected"]);
  });

  it("an unresolvable host name disconnects at once, without reconnect attempts", async () => {
    const handshake = vi.fn(
      dispatched(async () => Promise.reject(new PickerProofOwnerError("targetHostUnresolved"))),
    );
    const { gate, phases } = recording({ handshake });
    await expect(gate.run("listFolders", async () => "x")).rejects.toMatchObject({
      code: "targetHostUnresolved",
    });
    expect(handshake).toHaveBeenCalledTimes(1);
    expect(phases()).toEqual(["connecting", "disconnected"]);
  });

  it("delivers one sign-in prompt, buffers the rest, and releases them after the sign-in", async () => {
    let signedIn = false;
    const prompt = new SshTargetAuthRequiredError("ssh:box", "password", "sign in");
    const { gate, phases } = recording({
      handshake: dispatched(async () => {
        if (!signedIn) throw prompt;
      }),
    });
    const results = Array.from({ length: 10 }, () =>
      gate
        .run("listFolders", async () => "listed")
        .then(
          (value) => value,
          (error: unknown) => error,
        ),
    );
    await delay(5);
    expect(phases()).toEqual(["connecting", "needsCredential"]);
    // An intermediate keyboard-interactive round is not a sign-in: nothing is re-run.
    await gate.run("keyboardInteractiveAnswer", async () => ({
      kind: "keyboardInteractivePrompt",
    }));
    expect(gate.state()).toBe("needsCredential");
    signedIn = true;
    await gate.run("credentialUnlockCommit", async () => ({
      kind: "credentialState",
      value: { unlocked: true },
    }));
    const settled = await Promise.all(results);
    expect(settled.filter((value) => value === prompt)).toHaveLength(1);
    expect(settled.filter((value) => value === "listed")).toHaveLength(9);
    expect(phases().slice(-2)).toEqual(["connecting", "connected"]);
  });

  it("re-delivers the prompt to the next caller once a waiter's wait for the sign-in ends", async () => {
    const prompt = new PickerProofOwnerError("credentialRequired");
    const { gate } = recording({
      handshake: dispatched(async () => Promise.reject(prompt)),
      credentialWaitMs: 15,
    });
    await expect(gate.run("listFolders", async () => "x")).rejects.toBe(prompt); // prompt 1
    await expect(gate.run("listFolders", async () => "x")).rejects.toBe(prompt); // waited 15 ms
    // The waiter that gave up re-opened the prompt, so the next caller waits once more and
    // then carries it (round 3: one prompt per round, never one per waiter).
    await expect(gate.run("listFolders", async () => "x")).rejects.toBe(prompt);
  });

  it("a prompt lookup (inspect) never resets a waiting target", async () => {
    const prompt = new PickerProofOwnerError("credentialRequired");
    const { gate } = recording({ handshake: dispatched(async () => Promise.reject(prompt)) });
    await expect(gate.run("listFolders", async () => "x")).rejects.toBe(prompt);
    await gate.run("inspectCredential", async () => "state");
    expect(gate.state()).toBe("needsCredential");
  });
});

describe("per-target connection gate: bounds and cancellation", () => {
  it("an aborted caller leaves the wait and its request never starts", async () => {
    const { gate } = recording({ handshake: () => new Promise(() => {}) });
    const controller = new AbortController();
    const start = vi.fn(async () => "mutated");
    const pending = gate.run("proofWorkspaceWrite", start, { signal: controller.signal });
    await delay(2);
    controller.abort(new Error("interrupted"));
    await expect(pending).rejects.toThrow("interrupted");
    expect(start).not.toHaveBeenCalled();
  });

  it("one deadline per request, and a cap on waiters", async () => {
    const { gate } = recording({
      handshake: () => new Promise(() => {}),
      requestDeadlineMs: 20,
      maxWaiters: 2,
    });
    const first = gate.run("listFolders", async () => "x");
    const second = gate.run("listFolders", async () => "x");
    await delay(2);
    await expect(gate.run("listFolders", async () => "x")).rejects.toMatchObject({
      code: "ownerBusy",
    });
    await expect(first).rejects.toMatchObject({ code: "connectionTimedOut" });
    await expect(second).rejects.toMatchObject({ code: "connectionTimedOut" });
  });

  it("times the handshake from dispatch: an unanswered handshake reconnects, then disconnects", async () => {
    const { gate } = recording({
      handshake: ({ onDispatch }) => {
        onDispatch();
        return new Promise(() => {});
      },
      handshakeTimeoutMs: 10,
      reconnectDelaysMs: [],
    });
    await expect(gate.run("listFolders", async () => "x")).rejects.toMatchObject({
      code: "connectionTimedOut",
    });
    expect(gate.state()).toBe("disconnected");
  });

  it("withdraws a handshake still queued when its time is up, without blaming the host", async () => {
    let withdrawn = false;
    const { gate } = recording({
      handshake: ({ signal }) =>
        new Promise((_, reject) =>
          signal.addEventListener("abort", () => {
            withdrawn = true;
            reject(signal.reason);
          }),
        ),
      handshakeTimeoutMs: 10,
    });
    await expect(gate.run("listFolders", async () => "x")).rejects.toMatchObject({
      code: "connectionTimedOut",
    });
    expect(withdrawn).toBe(true);
    expect(gate.state()).toBe("idle"); // a cooldown, not a reconnect or a disconnect
  });
});

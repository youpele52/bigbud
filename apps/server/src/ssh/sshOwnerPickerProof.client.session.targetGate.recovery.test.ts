import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, it, vi } from "vitest";

import { makeSessionQueue, markUnsent } from "./sshOwnerPickerProof.client.session.queue.ts";
import {
  makeTargetGate,
  type TargetGateChange,
  type TargetGateOptions,
} from "./sshOwnerPickerProof.client.session.targetGate.ts";
import type { HandshakeAttempt } from "./sshOwnerPickerProof.client.session.targetGate.wait.ts";
import { PickerProofOwnerError } from "./sshOwnerPickerProof.codec.wire.ts";

const lost = () => new PickerProofOwnerError("transportLost");
const noSleep = async () => undefined;

function recording(options: TargetGateOptions = {}) {
  const changes: TargetGateChange[] = [];
  const gate = makeTargetGate({ sleep: noSleep, ...options, onChange: (c) => changes.push(c) });
  return { gate, changes, phases: () => changes.map((c) => c.phase) };
}

const dispatched =
  (outcome: () => Promise<unknown>) =>
  ({ onDispatch }: HandshakeAttempt) => {
    onDispatch();
    return outcome();
  };

/** Resolves when a real timer fires: proof that the event loop was never starved. */
const timerFires = () => new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 20));

describe("per-target connection gate: never a tight retry loop", () => {
  it("a handshake refused unsent by a saturated real queue settles its waiters; timers still fire", async () => {
    const queue = makeSessionQueue({ maxWaiters: 1 });
    // Saturate the queue: one in flight, one waiting.
    const blocker = queue.run(() => new Promise(() => {}));
    void queue.run(async () => undefined).catch(() => undefined);
    const { gate } = recording({
      handshake: ({ signal, onDispatch }) =>
        queue.run(async () => "listed", { signal, onDispatch, interactive: true }),
    });
    const waiters = Array.from({ length: 20 }, () =>
      gate
        .run("listFolders", async () => "x")
        .then(
          () => "ok",
          (error: unknown) => (error as { code?: string }).code ?? "error",
        ),
    );
    const [fired, settled] = await Promise.all([timerFires(), Promise.all(waiters)]);
    expect(fired).toBe(true);
    expect(new Set(settled)).toEqual(new Set(["ownerBusy"]));
    expect(gate.state()).toBe("idle");
    void blocker;
  });

  it("an untyped handshake failure settles its waiters and cools down before retrying", async () => {
    const handshake = vi.fn(dispatched(async () => Promise.reject(new Error("boom"))));
    const { gate } = recording({ handshake });
    const waiters = Array.from({ length: 20 }, () =>
      gate.run("listFolders", async () => "x").catch((error: unknown) => error),
    );
    const [fired, settled] = await Promise.all([timerFires(), Promise.all(waiters)]);
    expect(fired).toBe(true);
    expect(settled.every((error) => (error as Error).message === "boom")).toBe(true);
    expect(handshake).toHaveBeenCalledTimes(1);
    // Within the cooldown, a new caller gets the same failure without a new handshake.
    await expect(gate.run("listFolders", async () => "x")).rejects.toThrow("boom");
    expect(handshake).toHaveBeenCalledTimes(1);
  });

  it("a never-sent handshake refusal (markUnsent) is shared, not retried in a loop", async () => {
    const handshake = vi.fn(async () =>
      Promise.reject(markUnsent(new PickerProofOwnerError("ownerBusy"))),
    );
    const { gate } = recording({ handshake });
    const [fired, result] = await Promise.all([
      timerFires(),
      gate.run("listFolders", async () => "x").catch((error: unknown) => error),
    ]);
    expect(fired).toBe(true);
    expect(result).toMatchObject({ code: "ownerBusy" });
    expect(handshake).toHaveBeenCalledTimes(1);
  });
});

describe("per-target connection gate: reconnect", () => {
  it("resends a lost read once after the reconnect; never resends anything else", async () => {
    let up = true;
    const { gate } = recording({
      handshake: dispatched(async () => (up ? undefined : Promise.reject(lost()))),
      sleep: () => delay(5),
    });
    await gate.run("listFolders", async () => "warm");
    up = false;
    let reads = 0;
    const read = gate.run(
      "proofWorkspaceGit",
      async () => {
        reads += 1;
        if (reads === 1) {
          setTimeout(() => (up = true), 1);
          throw lost();
        }
        return "status";
      },
      { replaySafe: true },
    );
    await expect(read).resolves.toBe("status");
    expect(reads).toBe(2);
    const input = vi.fn(async () => Promise.reject(lost()));
    await expect(gate.run("proofTerminalInput", input)).rejects.toMatchObject({
      code: "connectionLostNotRetried",
    });
    expect(input).toHaveBeenCalledTimes(1);
  });

  it("gives up after three attempts with backoff; a manual reset connects again", async () => {
    const waits: number[] = [];
    let up = true;
    const { gate, phases } = recording({
      handshake: dispatched(async () => (up ? undefined : Promise.reject(lost()))),
      sleep: async (ms) => void waits.push(ms),
    });
    await gate.run("listFolders", async () => "warm");
    up = false;
    await expect(
      gate.run("listFolders", async () => Promise.reject(lost()), { replaySafe: true }),
    ).rejects.toMatchObject({ code: "transportLost" });
    expect(waits).toEqual([500, 2_000, 5_000]);
    const untouched = vi.fn(async () => "x");
    await expect(gate.run("listFolders", untouched)).rejects.toMatchObject({
      code: "transportLost",
    });
    expect(untouched).not.toHaveBeenCalled();
    up = true;
    await gate.reset();
    expect(phases().slice(-2)).toEqual(["connecting", "connected"]);
    await expect(gate.run("listFolders", untouched)).resolves.toBe("x");
  });

  it("a reset during reconnect backoff ends the old loop (no double loops)", async () => {
    let releaseSleep!: () => void;
    const sleep = vi.fn(() => new Promise<void>((resolve) => (releaseSleep = resolve)));
    let up = true;
    const handshake = vi.fn(dispatched(async () => (up ? undefined : Promise.reject(lost()))));
    const { gate } = recording({ handshake, sleep });
    await gate.run("listFolders", async () => "warm");
    gate.connectionLost("heartbeat");
    expect(gate.state()).toBe("reconnecting");
    await gate.reset();
    const callsAfterReset = handshake.mock.calls.length;
    releaseSleep();
    await delay(5);
    expect(handshake.mock.calls.length).toBe(callsAfterReset);
    expect(gate.state()).toBe("connected");
  });

  it("an explicit Connect ends a reconnect loop and releases its waiters at once", async () => {
    let releaseSleep!: () => void;
    const handshake = vi.fn(dispatched(async () => undefined));
    const { gate } = recording({
      handshake,
      sleep: () => new Promise<void>((resolve) => (releaseSleep = resolve)),
    });
    await gate.run("listFolders", async () => "warm");
    gate.connectionLost("heartbeat");
    const waiter = gate.run("listFolders", async () => "after");
    await delay(2);
    await gate.run("connect", async () => ({ kind: "connection" }));
    await expect(waiter).resolves.toBe("after");
    const calls = handshake.mock.calls.length;
    releaseSleep();
    await delay(5);
    expect(handshake.mock.calls.length).toBe(calls); // the old loop did not run again
  });

  it("closing the session during reconnect backoff: no handshake and no publish afterwards", async () => {
    let closed = false;
    let releaseSleep!: () => void;
    const changes: TargetGateChange[] = [];
    const handshake = vi.fn(dispatched(async () => undefined));
    const gate = makeTargetGate({
      handshake,
      closed: () => closed,
      sleep: () => new Promise<void>((resolve) => (releaseSleep = resolve)),
      onChange: (change) => changes.push(change),
    });
    await gate.run("listFolders", async () => "warm");
    gate.connectionLost("heartbeat");
    const handshakes = handshake.mock.calls.length;
    const published = changes.length;
    closed = true;
    releaseSleep();
    await delay(5);
    expect(handshake.mock.calls.length).toBe(handshakes);
    expect(changes.length).toBe(published);
    await expect(gate.run("listFolders", async () => "x")).rejects.toMatchObject({
      code: "ownerUnavailable",
    });
  });
});

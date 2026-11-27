import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, it, vi } from "vitest";

import {
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_MISS_LIMIT,
  makeTargetHeartbeat,
  type HeartbeatPing,
} from "./sshOwnerPickerProof.client.session.heartbeat.ts";

function setup(ping: HeartbeatPing, queueWaitMs = 30) {
  let now = 0;
  let phase = "connected";
  const gate = {
    state: () => phase as never,
    connectionLost: vi.fn(() => {
      phase = "reconnecting";
    }),
  };
  const onMissed = vi.fn();
  const onRecovered = vi.fn();
  const beat = makeTargetHeartbeat({
    gate,
    ping,
    onMissed,
    onRecovered,
    now: () => now,
    timeoutMs: 20,
    queueWaitMs,
  });
  return { beat, gate, onMissed, onRecovered, advance: (ms: number) => (now += ms) };
}

/** A ping that reaches the pipe at once and settles as `outcome` says. */
const dispatched =
  (outcome: () => Promise<unknown>): HeartbeatPing =>
  (_signal, onDispatch) => {
    onDispatch();
    return outcome();
  };

describe("target heartbeat", () => {
  it("skips the ping while recent traffic proves the target alive", async () => {
    const ping = vi.fn(dispatched(async () => undefined));
    const { beat, advance } = setup(ping);
    advance(HEARTBEAT_INTERVAL_MS - 1);
    await beat.tick();
    beat.noteTraffic();
    advance(HEARTBEAT_INTERVAL_MS - 1);
    await beat.tick();
    expect(ping).not.toHaveBeenCalled();
    advance(1);
    await beat.tick();
    expect(ping).toHaveBeenCalledTimes(1);
  });

  it("counts failed and unanswered pings after dispatch, then reconnects at the limit", async () => {
    let calls = 0;
    const ping: HeartbeatPing = (_signal, onDispatch) => {
      calls += 1;
      onDispatch();
      return calls % 2 ? Promise.reject(new Error("down")) : delay(40);
    };
    const { beat, gate, onMissed, advance } = setup(ping);
    for (let index = 0; index < HEARTBEAT_MISS_LIMIT; index++) {
      advance(HEARTBEAT_INTERVAL_MS);
      await beat.tick();
      await beat.outstanding();
    }
    expect(onMissed.mock.calls.map(([missed]) => missed)).toEqual([1, 2, 3, 4]);
    expect(gate.connectionLost).toHaveBeenCalledWith("heartbeat");
  });

  it("does not count a ping that never left a busy queue, and withdraws it", async () => {
    let aborted = false;
    const ping: HeartbeatPing = (signal) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => {
          aborted = true;
          reject(signal.reason);
        });
      });
    const { beat, onMissed, advance } = setup(ping, 10);
    advance(HEARTBEAT_INTERVAL_MS);
    await beat.tick();
    expect(aborted).toBe(true);
    expect(onMissed).not.toHaveBeenCalled();
    expect(beat.missed()).toBe(0);
  });

  it("keeps one ping outstanding: a slow answer blocks the next tick until it settles", async () => {
    let finish!: () => void;
    const ping = vi.fn<HeartbeatPing>((_signal, onDispatch) => {
      onDispatch();
      return new Promise<void>((resolve) => (finish = resolve));
    });
    const { beat, advance } = setup(ping);
    advance(HEARTBEAT_INTERVAL_MS);
    await beat.tick(); // deadline passes: a miss, but the request is still in flight
    advance(HEARTBEAT_INTERVAL_MS);
    await beat.tick();
    expect(ping).toHaveBeenCalledTimes(1);
    finish();
    await beat.outstanding();
    advance(HEARTBEAT_INTERVAL_MS);
    await beat.tick();
    expect(ping).toHaveBeenCalledTimes(2);
  });

  it("reports recovery after a miss", async () => {
    let fail = true;
    const { beat, onRecovered, advance } = setup(
      dispatched(async () => {
        if (fail) throw new Error("down");
      }),
    );
    advance(HEARTBEAT_INTERVAL_MS);
    await beat.tick();
    fail = false;
    advance(HEARTBEAT_INTERVAL_MS);
    await beat.tick();
    expect(onRecovered).toHaveBeenCalledTimes(1);
  });
});

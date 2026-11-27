/**
 * Per-target heartbeat on a connected owner target.
 *
 * Every `HEARTBEAT_INTERVAL_MS` a target with no recent traffic is pinged with one cheap,
 * read-only request over its existing master (production: `listTerminalShells`, which reads
 * `/etc/shells` through a mux session and never dials). Traffic within the interval already
 * proves the target alive.
 *
 * The answer deadline (`HEARTBEAT_TIMEOUT_MS`) starts when the ping reaches the owner pipe,
 * not while it waits in the session queue behind other targets' work. A ping still queued
 * after one interval is aborted out of the queue and counts as nothing (the pipe is busy,
 * which says nothing about this target). A ping that fails, or does not answer within the
 * deadline after dispatch, is a miss; `HEARTBEAT_MISS_LIMIT` consecutive misses hand the
 * target to the gate's reconnect. Exactly one ping is outstanding at a time: the next tick
 * waits until the previous ping's request has settled, even after its deadline.
 *
 * @module sshOwnerPickerProof.client.session.heartbeat
 */
import type { TargetGate } from "./sshOwnerPickerProof.client.session.targetGate.ts";

export const HEARTBEAT_INTERVAL_MS = 5_000;
export const HEARTBEAT_TIMEOUT_MS = 5_000;
export const HEARTBEAT_MISS_LIMIT = 5;

export type HeartbeatPing = (signal: AbortSignal, onDispatch: () => void) => Promise<unknown>;

export interface TargetHeartbeat {
  readonly noteTraffic: () => void;
  readonly tick: () => Promise<void>;
  readonly missed: () => number;
  /** The ping request still in flight, if any. */
  readonly outstanding: () => Promise<unknown> | undefined;
}

type Verdict = "answered" | "missed" | "busy";

export function makeTargetHeartbeat(input: {
  readonly gate: Pick<TargetGate, "state" | "connectionLost">;
  readonly ping: HeartbeatPing;
  readonly onMissed: (missed: number) => void;
  readonly onRecovered: () => void;
  readonly now?: () => number;
  readonly timeoutMs?: number;
  /** How long a ping may wait in the queue before it is withdrawn (default: one interval). */
  readonly queueWaitMs?: number;
}): TargetHeartbeat {
  const now = input.now ?? Date.now;
  const timeoutMs = input.timeoutMs ?? HEARTBEAT_TIMEOUT_MS;
  const queueWaitMs = input.queueWaitMs ?? HEARTBEAT_INTERVAL_MS;
  let lastTraffic = now();
  let missed = 0;
  let outstanding: Promise<unknown> | undefined;

  const recovered = () => {
    if (missed === 0) return;
    missed = 0;
    input.onRecovered();
  };

  const ping = () =>
    new Promise<Verdict>((resolve) => {
      const controller = new AbortController();
      let dispatched = false;
      let answerTimer: ReturnType<typeof setTimeout> | undefined;
      const queueTimer = setTimeout(() => {
        if (dispatched) return;
        controller.abort(new Error("heartbeat withdrawn"));
        resolve("busy");
      }, queueWaitMs);
      queueTimer.unref?.();
      const request = input.ping(controller.signal, () => {
        dispatched = true;
        clearTimeout(queueTimer);
        answerTimer = setTimeout(() => resolve("missed"), timeoutMs);
        answerTimer.unref?.();
      });
      const settled = request.then(
        () => resolve("answered"),
        () => resolve(dispatched ? "missed" : "busy"),
      );
      outstanding = settled.finally(() => {
        clearTimeout(queueTimer);
        if (answerTimer !== undefined) clearTimeout(answerTimer);
        outstanding = undefined;
      });
    });

  return {
    noteTraffic() {
      lastTraffic = now();
      recovered();
    },
    async tick() {
      if (outstanding || input.gate.state() !== "connected") return;
      if (now() - lastTraffic < HEARTBEAT_INTERVAL_MS) return;
      const verdict = await ping();
      if (verdict === "busy") return;
      if (verdict === "answered") {
        lastTraffic = now();
        return recovered();
      }
      // The gate may already be reconnecting (the ping itself reported a lost transport).
      if (input.gate.state() !== "connected") return;
      missed += 1;
      if (missed >= HEARTBEAT_MISS_LIMIT) {
        missed = 0;
        input.gate.connectionLost("heartbeat");
      } else input.onMissed(missed);
    },
    missed: () => missed,
    outstanding: () => outstanding,
  };
}

import type { Duplex } from "node:stream";

import {
  CUA_RECOVERY_PROTOCOL_VERSION,
  createCuaRecoveryLineReader,
  encodeCuaRecoveryRecord,
  isCuaRecoveryEndpointAllowed,
  type CuaRecoveryRecord,
} from "@bigbud/shared/cua-driver/recoveryProtocol";

/** What the driver does at each step; `verify` runs outside the blocked action queue. */
export interface CuaRecoveryHandler {
  /** The active daemon is gone: invalidate the operation epoch and stop admitting work. */
  readonly retired: () => void;
  /** Fresh proxy initialization and strict inventory against `endpoint`, bounded by `timeoutMs`. */
  readonly verify: (endpoint: string, timeoutMs: number) => Promise<void>;
  /** Electron confirmed the acknowledged replacement: switch to it and admit new work. */
  readonly activated: (endpoint: string) => void;
  /** The hand-off failed: stay retired until a clean restart. */
  readonly failed: () => void;
}

/** Fixed for one backend launch, read from the env the desktop launched it with. */
export interface CuaRecoveryLaunch {
  readonly endpoint: string;
  readonly generation: number;
  readonly profile: string;
}

export interface CuaRecoveryLink {
  readonly isAttached: () => boolean;
  readonly activeIncarnation: () => number;
  /** `true` once an incarnation newer than `afterIncarnation` is active; `false` on failure. */
  readonly waitForActivation: (afterIncarnation: number, timeoutMs: number) => Promise<boolean>;
  readonly close: () => void;
}

export interface CuaRecoveryLinkOptions {
  readonly verifyTimeoutMs?: number;
  readonly activateTimeoutMs?: number;
  /** Bound on the wait for `ready` after `retired`; longer than Electron's recovery budget. */
  readonly retiredTimeoutMs?: number;
  readonly platform?: NodeJS.Platform;
}

interface Pending {
  readonly incarnation: number;
  phase: "retired" | "verifying" | "acked";
  endpoint: string | null;
  generation: number;
  timer: ReturnType<typeof setTimeout> | null;
}

interface Waiter {
  readonly after: number;
  readonly resolve: (activated: boolean) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * Server end of the private recovery pipe. The first record pins the launch id. Stale,
 * duplicate and out-of-order records are discarded; a malformed or oversized frame, another
 * launch, an `ack` from the desktop, a disallowed or reused endpoint, a non-increasing
 * generation, another profile, a failed verification, a missing activation or pipe loss close
 * the link for good (fail closed) and leave the driver retired.
 */
export function makeCuaRecoveryLink(
  stream: Duplex,
  launch: CuaRecoveryLaunch,
  handler: () => CuaRecoveryHandler | null,
  options: CuaRecoveryLinkOptions = {},
): CuaRecoveryLink {
  const verifyTimeoutMs = options.verifyTimeoutMs ?? 8_000;
  const activateTimeoutMs = options.activateTimeoutMs ?? 5_000;
  const retiredTimeoutMs = options.retiredTimeoutMs ?? 25_000;
  const usedEndpoints = new Set([launch.endpoint]);
  const waiters = new Set<Waiter>();
  let closed = false;
  let launchId: string | null = null;
  let highest = 0;
  let active = 0;
  let generation = launch.generation;
  let pending: Pending | null = null;

  const settleWaiters = () => {
    for (const waiter of waiters) {
      if (!closed && active <= waiter.after) continue;
      waiters.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.resolve(!closed || active > waiter.after);
    }
  };

  const close = () => {
    if (closed) return;
    closed = true;
    const abandoned = pending;
    pending = null;
    if (abandoned?.timer) clearTimeout(abandoned.timer);
    if (abandoned) handler()?.failed();
    settleWaiters();
    stream.removeAllListeners("data");
    stream.on("error", () => {});
    if (!stream.destroyed) stream.destroy();
  };

  const sendAck = (incarnation: number): boolean => {
    if (closed || stream.destroyed || launchId === null) return false;
    try {
      stream.write(
        encodeCuaRecoveryRecord({
          v: CUA_RECOVERY_PROTOCOL_VERSION,
          type: "ack",
          launch: launchId,
          incarnation,
        }),
        (error) => {
          if (error) close();
        },
      );
      return true;
    } catch {
      return false;
    }
  };

  const verify = (current: Pending, endpoint: string) => {
    const target = handler();
    if (!target) return close();
    const timeout = new Promise<never>((_, reject) => {
      current.timer = setTimeout(
        () => reject(new Error("verification timed out")),
        verifyTimeoutMs,
      );
    });
    void Promise.race([target.verify(endpoint, verifyTimeoutMs), timeout]).then(
      () => {
        if (closed || pending !== current) return;
        if (current.timer) clearTimeout(current.timer);
        // Ready for `activate` before the ack leaves, however fast Electron answers.
        current.phase = "acked";
        current.timer = setTimeout(() => {
          if (pending === current) close();
        }, activateTimeoutMs);
        if (!sendAck(current.incarnation)) close();
      },
      () => {
        if (current.timer) clearTimeout(current.timer);
        if (pending === current) close();
      },
    );
  };

  const onRecord = (record: CuaRecoveryRecord) => {
    if (closed) return;
    if (record.type === "ack") return close();
    if (launchId === null) launchId = record.launch;
    else if (record.launch !== launchId) return close();
    if (record.type === "retired") {
      if (record.incarnation <= highest) return;
      highest = record.incarnation;
      if (pending?.timer) clearTimeout(pending.timer);
      const opened: Pending = {
        incarnation: record.incarnation,
        phase: "retired",
        endpoint: null,
        generation,
        timer: null,
      };
      // Electron sends nothing when it abandons a replacement; never wait for `ready` forever.
      opened.timer = setTimeout(() => {
        if (pending === opened && opened.phase === "retired") close();
      }, retiredTimeoutMs);
      pending = opened;
      handler()?.retired();
      return;
    }
    const current = pending;
    if (!current || current.incarnation !== record.incarnation) return;
    if (record.type === "ready") {
      if (current.phase !== "retired") return;
      const nextGeneration = Number(record.generation);
      if (
        record.profile !== launch.profile ||
        !Number.isSafeInteger(nextGeneration) ||
        nextGeneration <= generation ||
        usedEndpoints.has(record.endpoint) ||
        !isCuaRecoveryEndpointAllowed(record.endpoint, launch.endpoint, options.platform)
      )
        return close();
      usedEndpoints.add(record.endpoint);
      if (current.timer) clearTimeout(current.timer);
      current.phase = "verifying";
      current.endpoint = record.endpoint;
      current.generation = nextGeneration;
      return verify(current, record.endpoint);
    }
    if (current.phase !== "acked" || current.endpoint === null) return;
    if (current.timer) clearTimeout(current.timer);
    pending = null;
    active = current.incarnation;
    generation = current.generation;
    handler()?.activated(current.endpoint);
    settleWaiters();
  };

  stream.on("data", createCuaRecoveryLineReader(onRecord, close));
  stream.once("close", close);
  stream.once("end", close);
  stream.once("error", close);

  return {
    isAttached: () => !closed,
    activeIncarnation: () => active,
    waitForActivation: (after, timeoutMs) => {
      if (active > after) return Promise.resolve(true);
      if (closed) return Promise.resolve(false);
      return new Promise((resolve) => {
        const waiter: Waiter = {
          after,
          resolve,
          timer: setTimeout(() => {
            waiters.delete(waiter);
            resolve(false);
          }, timeoutMs),
        };
        waiters.add(waiter);
      });
    },
    close,
  };
}

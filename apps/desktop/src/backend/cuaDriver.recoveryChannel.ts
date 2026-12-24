import { randomBytes } from "node:crypto";
import type { Duplex } from "node:stream";

import {
  CUA_RECOVERY_PROTOCOL_VERSION,
  createCuaRecoveryLineReader,
  encodeCuaRecoveryRecord,
  type CuaRecoveryDesktopRecord,
  type CuaRecoveryRecord,
} from "@bigbud/shared/cua-driver/recoveryProtocol";

/**
 * Desktop end of the private Cua recovery pipe to the one backend child this main process
 * spawned. Electron owns the per-launch `launch` id and the monotonically increasing
 * incarnation. Any malformed or oversized frame, unexpected record type, write failure or pipe
 * loss detaches the channel for the rest of the launch (fail closed): the daemon then stays
 * retired exactly as without a channel. Frame contents are never logged.
 */

interface AckWaiter {
  readonly incarnation: number;
  readonly resolve: (acked: boolean) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface Channel {
  readonly stream: Duplex;
  readonly launch: string;
  incarnation: number;
  waiter: AckWaiter | null;
}

let channel: Channel | null = null;

function settleWaiter(target: Channel, acked: boolean): void {
  const waiter = target.waiter;
  if (!waiter) return;
  target.waiter = null;
  clearTimeout(waiter.timer);
  waiter.resolve(acked);
}

function onServerRecord(target: Channel, record: CuaRecoveryRecord): void {
  if (channel !== target) return;
  if (record.type !== "ack" || record.launch !== target.launch) {
    detachCuaRecoveryChannel();
    return;
  }
  // A stale or duplicate ack names another incarnation; it never completes this one.
  if (target.waiter?.incarnation === record.incarnation) settleWaiter(target, true);
}

/** Attach only the inherited descriptor of the backend child this desktop process spawned. */
export function attachCuaRecoveryChannel(stream: Duplex): () => void {
  detachCuaRecoveryChannel();
  const attached: Channel = {
    stream,
    launch: randomBytes(16).toString("hex"),
    incarnation: 0,
    waiter: null,
  };
  channel = attached;
  const onClose = () => {
    if (channel === attached) detachCuaRecoveryChannel();
  };
  stream.on(
    "data",
    createCuaRecoveryLineReader((record) => onServerRecord(attached, record), onClose),
  );
  stream.once("close", onClose);
  stream.once("end", onClose);
  stream.once("error", onClose);
  return onClose;
}

export function detachCuaRecoveryChannel(): void {
  const previous = channel;
  channel = null;
  if (!previous) return;
  settleWaiter(previous, false);
  previous.stream.removeAllListeners("data");
  previous.stream.on("error", () => {});
  if (!previous.stream.destroyed) previous.stream.destroy();
}

export function isCuaRecoveryChannelAttached(): boolean {
  return channel !== null && !channel.stream.destroyed;
}

function send(target: Channel, record: CuaRecoveryDesktopRecord): boolean {
  if (channel !== target || target.stream.destroyed) return false;
  try {
    target.stream.write(encodeCuaRecoveryRecord(record), (error) => {
      if (error && channel === target) detachCuaRecoveryChannel();
    });
    return true;
  } catch {
    detachCuaRecoveryChannel();
    return false;
  }
}

/** Opens the next incarnation; `null` when no channel can carry it (stay retired). */
export function announceCuaDaemonRetired(): number | null {
  const target = channel;
  if (!target || target.stream.destroyed) return null;
  settleWaiter(target, false);
  target.incarnation += 1;
  const incarnation = target.incarnation;
  return send(target, {
    v: CUA_RECOVERY_PROTOCOL_VERSION,
    type: "retired",
    launch: target.launch,
    incarnation,
  })
    ? incarnation
    : null;
}

/**
 * Sends `ready` for `incarnation` and waits up to `timeoutMs` for the server's exact `ack`.
 * `false` on timeout, pipe loss, a malformed frame or a newer incarnation.
 */
export function announceCuaDaemonReady(
  incarnation: number,
  ready: { readonly endpoint: string; readonly generation: string; readonly profile: string },
  timeoutMs: number,
): Promise<boolean> {
  const target = channel;
  if (!target || target.incarnation !== incarnation || target.waiter) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    target.waiter = {
      incarnation,
      resolve,
      timer: setTimeout(() => settleWaiter(target, false), Math.max(0, timeoutMs)),
    };
    let sent = false;
    try {
      sent = send(target, {
        v: CUA_RECOVERY_PROTOCOL_VERSION,
        type: "ready",
        launch: target.launch,
        incarnation,
        ...ready,
      });
    } finally {
      if (!sent) settleWaiter(target, false);
    }
  });
}

/**
 * Confirms the acknowledged incarnation; the server admits new work only after this. Resolves
 * `true` only once the record was flushed to the pipe, so a failed write never leaves Electron
 * treating a replacement as active while the server has given up on it.
 */
export function activateCuaDaemon(incarnation: number): Promise<boolean> {
  const target = channel;
  if (!target || target.incarnation !== incarnation || target.stream.destroyed) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    try {
      target.stream.write(
        encodeCuaRecoveryRecord({
          v: CUA_RECOVERY_PROTOCOL_VERSION,
          type: "activate",
          launch: target.launch,
          incarnation,
        }),
        (error) => {
          if (error && channel === target) detachCuaRecoveryChannel();
          resolve(!error && channel === target && target.incarnation === incarnation);
        },
      );
    } catch {
      detachCuaRecoveryChannel();
      resolve(false);
    }
  });
}

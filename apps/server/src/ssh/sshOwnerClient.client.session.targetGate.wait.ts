/**
 * Barriers the per-target connection gate holds requests behind, with bounded waits.
 *
 * Every wait is capped three ways: a per-request deadline (typed `connectionTimedOut`),
 * the caller's own `AbortSignal` (an interrupted caller leaves at once and its request is
 * never started), and a per-barrier waiter limit (typed `ownerBusy`). Refusals raised here
 * never reached the owner, so they are marked unsent.
 *
 * @module sshOwnerClient.client.session.targetGate.wait
 */
import { markUnsent } from "./sshOwnerClient.client.session.queue.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";

export interface Barrier {
  readonly promise: Promise<void>;
  readonly release: () => void;
  waiters: number;
}

export function makeBarrier(): Barrier {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release, waiters: 0 };
}

export interface BarrierWait {
  readonly waitMs: number;
  readonly maxWaiters: number;
  readonly signal?: AbortSignal | undefined;
  /** Thrown when the deadline passes (default: `connectionTimedOut`). */
  readonly onTimeout?: () => unknown;
}

/** Resolves when `barrier` is released; rejects on deadline, abort or a full barrier. */
export async function waitAtBarrier(barrier: Barrier, wait: BarrierWait): Promise<void> {
  const { signal } = wait;
  signal?.throwIfAborted();
  if (barrier.waiters >= wait.maxWaiters)
    throw markUnsent(new SshOwnerClientOwnerError("ownerBusy"));
  barrier.waiters += 1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    await Promise.race([
      barrier.promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              wait.onTimeout?.() ?? markUnsent(new SshOwnerClientOwnerError("connectionTimedOut")),
            ),
          wait.waitMs,
        );
        timer.unref?.();
        if (signal) {
          onAbort = () => reject(signal.reason);
          signal.addEventListener("abort", onAbort, { once: true });
        }
      }),
    ]);
  } finally {
    barrier.waiters -= 1;
    if (timer !== undefined) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
}

/** One macrotask turn: a new handshake never starts in the same microtask chain. */
export const yieldToEventLoop = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 0).unref?.());

export interface HandshakeAttempt {
  /** Aborted when the attempt ends (superseded, or its queue wait expired). */
  readonly signal: AbortSignal;
  /** The handshake request reached the owner pipe: its answer deadline starts now. */
  readonly onDispatch: () => void;
}

/**
 * Runs one handshake attempt. Its answer deadline starts at dispatch, so time spent in the
 * session queue behind other targets' work never counts against the host. A handshake that
 * is not dispatched within `queueWaitMs` is withdrawn from the queue and fails unsent
 * (`connectionTimedOut`): the pipe was busy, which says nothing about the host. One that is
 * dispatched but unanswered within `answerMs` fails sent (`connectionTimedOut`, a reconnect).
 */
export function runHandshakeAttempt(
  handshake: (attempt: HandshakeAttempt) => Promise<unknown>,
  controller: AbortController,
  limits: { readonly answerMs: number; readonly queueWaitMs: number },
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let answerTimer: ReturnType<typeof setTimeout> | undefined;
    const queueTimer = setTimeout(() => {
      controller.abort(new Error("handshake withdrawn"));
      reject(markUnsent(new SshOwnerClientOwnerError("connectionTimedOut")));
    }, limits.queueWaitMs);
    queueTimer.unref?.();
    const onDispatch = () => {
      clearTimeout(queueTimer);
      answerTimer = setTimeout(
        () => reject(new SshOwnerClientOwnerError("connectionTimedOut")),
        limits.answerMs,
      );
      answerTimer.unref?.();
    };
    handshake({ signal: controller.signal, onDispatch })
      .then(resolve, reject)
      .finally(() => {
        clearTimeout(queueTimer);
        if (answerTimer !== undefined) clearTimeout(answerTimer);
      });
  });
}

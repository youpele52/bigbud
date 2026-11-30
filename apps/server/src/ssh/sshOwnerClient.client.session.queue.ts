/**
 * FIFO admission queue for the single owner pipe.
 *
 * The v1 owner serves one request/reply exchange at a time per session (no request
 * multiplexing: `owner/session.rs` reads, dispatches and replies in order, and the
 * client pipe has no inbox). One production owner session is shared by every target,
 * terminal poll, Git status, provider bridge and picker request, so the session must
 * serialise them. Concurrency is never a refusal: every request waits its turn in
 * arrival order, bounded by a queue length and a per-request wait deadline, and a
 * closed session rejects every waiter typed (`ownerUnavailable`).
 *
 * - FIFO across all targets: a 25 ms terminal poll re-enqueues only after its own
 *   reply, so it interleaves fairly with Git, provider and picker requests.
 * - Backpressure: past `maxQueued` waiters a request is refused `ownerBusy` at once,
 *   and a waiter that does not reach the pipe within its wait deadline is refused
 *   `ownerBusy` without touching the pipe.
 * - Cancellation: an aborted waiter leaves the queue at once; nothing was sent.
 * - A task starts synchronously when the queue is idle, so an idle session
 *   dispatches in the caller's tick exactly as before.
 *
 * @module sshOwnerClient.client.session.queue
 */
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";

/**
 * Refusals that never reached the owner (a closed session, a full or expired queue): any
 * request, mutation or not, is safe to retry once on a new owner session.
 */
const unsentErrors = new WeakSet<object>();
export const markUnsent = <E extends object>(error: E): E => {
  unsentErrors.add(error);
  return error;
};
export const isUnsentOwnerError = (error: unknown): boolean =>
  typeof error === "object" && error !== null && unsentErrors.has(error);

/**
 * A request taken back from the queue, unsent, because its target stopped answering: the
 * target's gate holds it until the reconnect settles, instead of letting it block every
 * other host's requests on the shared pipe until its own timeout.
 */
const withdrawnErrors = new WeakSet<object>();
export const isWithdrawnRequest = (error: unknown): boolean =>
  typeof error === "object" && error !== null && withdrawnErrors.has(error);
const withdrawn = () => {
  const error = markUnsent(new SshOwnerClientOwnerError("connectionTimedOut"));
  withdrawnErrors.add(error);
  return error;
};

/** Waiters beyond the one in-flight exchange. */
export const SESSION_QUEUE_MAX_WAITERS = 512;
/** Longest a request waits for its turn; each exchange still has its own reply deadline. */
export const SESSION_QUEUE_WAIT_MS = 90_000;

export interface SessionQueueRunOptions {
  /** Wait deadline for this request's turn (default `SESSION_QUEUE_WAIT_MS`). */
  readonly waitMs?: number;
  /** Code for an expired wait (default `ownerBusy`). */
  readonly expiredCode?: "ownerBusy" | "operationDenied";
  readonly signal?: AbortSignal | undefined;
  /**
   * Interactive work (terminal input, output replay and status) has its own lane: it is
   * served ahead of bulk work (at most `INTERACTIVE_STREAK` in a row while bulk work waits,
   * so neither starves) and has no wait deadline, only its caller's signal.
   */
  readonly interactive?: boolean | undefined;
  /** Called right before the request is written to the pipe (its turn has come). */
  readonly onDispatch?: (() => void) | undefined;
  /** The target this request is for (`withdraw` takes a lost target's waiters back). */
  readonly group?: string | undefined;
}

/** Interactive requests served in a row before one waiting bulk request goes. */
export const INTERACTIVE_STREAK = 4;

interface Waiter {
  readonly start: () => Promise<unknown>;
  readonly interactive: boolean;
  readonly group: string | undefined;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
  readonly cleanup: () => void;
}

export interface SessionQueue {
  /** Runs `start` once it is this request's turn on the pipe. */
  run<T>(start: () => Promise<T>, options?: SessionQueueRunOptions): Promise<T>;
  /** The in-flight exchange, if any. */
  readonly active: () => Promise<unknown> | undefined;
  /** An exchange is in flight or waiting. */
  readonly busy: () => boolean;
  /** Waiting requests (not counting the in-flight one). */
  readonly waiting: () => number;
  /** Rejects every waiter `ownerUnavailable` and refuses new requests; the in-flight one settles. */
  readonly close: () => void;
  /** Takes every waiting (unsent) request of `group` back, typed `isWithdrawnRequest`. */
  readonly withdraw: (group: string) => number;
}

export function makeSessionQueue(
  options: { readonly maxWaiters?: number; readonly waitMs?: number } = {},
): SessionQueue {
  const maxWaiters = options.maxWaiters ?? SESSION_QUEUE_MAX_WAITERS;
  const defaultWaitMs = options.waitMs ?? SESSION_QUEUE_WAIT_MS;
  const waiters: Waiter[] = [];
  let current: Promise<unknown> | undefined;
  let streak = 0;
  let closed = false;

  const remove = (waiter: Waiter) => {
    const index = waiters.indexOf(waiter);
    if (index < 0) return false;
    waiters.splice(index, 1);
    waiter.cleanup();
    return true;
  };

  const pump = () => {
    if (current !== undefined) return;
    const interactiveAt = waiters.findIndex((waiter) => waiter.interactive);
    const bulkWaiting = waiters.some((waiter) => !waiter.interactive);
    const index =
      interactiveAt >= 0 && (streak < INTERACTIVE_STREAK || !bulkWaiting)
        ? interactiveAt
        : waiters.findIndex((waiter) => !waiter.interactive);
    const next = index >= 0 ? waiters.splice(index, 1)[0] : undefined;
    if (!next) return;
    streak = next.interactive ? streak + 1 : 0;
    next.cleanup();
    let task: Promise<unknown>;
    try {
      task = next.start();
    } catch (error) {
      task = Promise.reject(error);
    }
    const settled = task.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    current = task;
    void settled.then((result) => {
      // Free the pipe before the caller continues, so a follow-up request the caller
      // makes from its own continuation (a credential prompt) queues instead of deadlocking.
      current = undefined;
      pump();
      if (result.ok) next.resolve(result.value);
      else next.reject(result.error);
    });
  };

  return {
    run<T>(start: () => Promise<T>, runOptions: SessionQueueRunOptions = {}): Promise<T> {
      if (closed)
        return Promise.reject(markUnsent(new SshOwnerClientOwnerError("ownerUnavailable")));
      if (runOptions.signal?.aborted) return Promise.reject(runOptions.signal.reason);
      if (waiters.length >= maxWaiters)
        return Promise.reject(markUnsent(new SshOwnerClientOwnerError("ownerBusy")));
      return new Promise<T>((resolve, reject) => {
        const waitMs = runOptions.waitMs ?? defaultWaitMs;
        const { signal } = runOptions;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const onAbort = () => {
          if (remove(waiter)) reject(signal?.reason);
        };
        const waiter: Waiter = {
          start: () => {
            runOptions.onDispatch?.();
            return start();
          },
          interactive: runOptions.interactive === true,
          group: runOptions.group,
          resolve: resolve as (value: unknown) => void,
          reject,
          cleanup: () => {
            if (timer !== undefined) clearTimeout(timer);
            timer = undefined;
            signal?.removeEventListener("abort", onAbort);
          },
        };
        waiters.push(waiter);
        if (current === undefined && waiters.length === 1) {
          pump();
          return;
        }
        if (!waiter.interactive) {
          timer = setTimeout(() => {
            if (remove(waiter))
              reject(
                markUnsent(new SshOwnerClientOwnerError(runOptions.expiredCode ?? "ownerBusy")),
              );
          }, waitMs);
          timer.unref?.();
        }
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    },
    active: () => current,
    busy: () => current !== undefined || waiters.length > 0,
    waiting: () => waiters.length,
    withdraw(group) {
      const taken = waiters.filter((waiter) => waiter.group === group);
      for (const waiter of taken) {
        remove(waiter);
        waiter.reject(withdrawn());
      }
      return taken.length;
    },
    close() {
      closed = true;
      for (const waiter of waiters.splice(0)) {
        waiter.cleanup();
        waiter.reject(markUnsent(new SshOwnerClientOwnerError("ownerUnavailable")));
      }
    },
  };
}

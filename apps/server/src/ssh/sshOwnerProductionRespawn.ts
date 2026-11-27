/**
 * Owner respawn after loss (reliability: predictable across owner exits). When the
 * live owner is lost, the backend re-runs its boot sequence, which re-attaches to a
 * parked owner or spawns a fresh one under the same fences. A failed attempt retries
 * with bounded backoff; an open owner resets it. Nothing retries until a loss: a
 * refused first boot (configuration, legacy fence) is never retried here.
 *
 * @module sshOwnerProductionRespawn
 */
export const SSH_OWNER_RESPAWN_DELAYS_MS: readonly number[] = [500, 2_000, 5_000, 15_000, 30_000];
/**
 * How long work waits for a respawned owner, and how long hosts show `reconnecting` after an
 * owner loss before `disconnected`: the first four respawn attempts (0.5 + 2 + 5 + 15 s, plus
 * their boots) fit inside it. One constant so a request never outlives the status, or the
 * reverse.
 */
export const SSH_OWNER_RESPAWN_WINDOW_MS = 60_000;

export interface SshOwnerRespawnTimers {
  readonly set: (run: () => void, ms: number) => unknown;
  readonly clear: (handle: unknown) => void;
}

const nodeTimers: SshOwnerRespawnTimers = {
  set: (run, ms) => {
    const timer = setTimeout(run, ms);
    timer.unref();
    return timer;
  },
  clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

export interface SshOwnerRespawn {
  /** The live owner was lost: schedule a boot attempt. */
  readonly lost: () => void;
  /** A boot attempt opened admission: stop retrying. */
  readonly opened: () => void;
  /** A boot attempt left admission closed: retry later, but only after a loss. */
  readonly failed: () => void;
  /** Backend shutdown: never boot again. */
  readonly dispose: () => void;
}

export function makeSshOwnerRespawn(input: {
  readonly boot: () => void;
  readonly delaysMs?: readonly number[];
  readonly timers?: SshOwnerRespawnTimers;
}): SshOwnerRespawn {
  const delays = input.delaysMs ?? SSH_OWNER_RESPAWN_DELAYS_MS;
  const timers = input.timers ?? nodeTimers;
  let attempt = 0;
  let recovering = false;
  let disposed = false;
  let pending: unknown;
  const schedule = () => {
    if (disposed || pending !== undefined) return;
    const delay = delays[Math.min(attempt, delays.length - 1)] ?? 30_000;
    attempt += 1;
    pending = timers.set(() => {
      pending = undefined;
      if (!disposed) input.boot();
    }, delay);
  };
  return {
    lost() {
      recovering = true;
      schedule();
    },
    opened() {
      recovering = false;
      attempt = 0;
    },
    failed() {
      if (recovering) schedule();
    },
    dispose() {
      disposed = true;
      if (pending !== undefined) timers.clear(pending);
      pending = undefined;
    },
  };
}

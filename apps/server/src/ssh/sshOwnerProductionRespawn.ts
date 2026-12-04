/**
 * Owner respawn (reliability: predictable across owner exits). When the live owner is
 * lost, or a boot leaves admission closed (including the very first one), the backend
 * re-runs its boot sequence, which re-attaches to a parked owner or spawns a fresh one
 * under the same fences. Attempts back off to the last delay and continue at that pace;
 * an open owner resets it. A first boot used to stay closed for good, so one stale
 * descriptor after a reboot locked SSH out until bigbud restarted. The legacy-drain
 * fence is a separate "refused" outcome and is never retried here.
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

/**
 * Closed-admission reasons a retry cannot fix on its own: a mismatched build or profile,
 * an unsafe state directory, or state that hydration refuses. They still retry, slowly,
 * so quitting another bigbud or repairing the directory recovers without a restart.
 */
const SLOW_RETRY_REASONS: ReadonlySet<string> = new Set([
  "owner-incompatible",
  "owner-version-incompatible",
  "owner-capability-missing",
  "owner-protocol-invalid",
  "owner-profile-mismatch",
  "owner-profile-unavailable",
  "owner-profile-missing",
  "owner-profile-not-canonical",
  "owner-profile-not-directory",
  "owner-profile-unexpected-boundary",
  "owner-profile-unsafe",
  "hydration-failed",
  "retirement-unverifiable",
  "pane-unrecoverable",
]);
export const SSH_OWNER_SLOW_RETRY_MS = 5 * 60_000;

export interface SshOwnerRespawn {
  /** The live owner was lost: schedule a boot attempt. */
  readonly lost: () => void;
  /** A boot attempt opened admission: reset the backoff and drop any queued attempt. */
  readonly opened: () => void;
  /**
   * A boot attempt (the first one included) left admission closed: retry with backoff,
   * slowly for reasons a retry cannot fix. Returns true when the reason changed since the
   * last attempt, so the caller logs once per reason rather than on every retry.
   */
  readonly failed: (reason?: string) => boolean;
  /** Backend shutdown or drain: never boot again. */
  readonly dispose: () => void;
}

export function makeSshOwnerRespawn(input: {
  readonly boot: () => void;
  readonly delaysMs?: readonly number[];
  readonly slowDelayMs?: number;
  readonly timers?: SshOwnerRespawnTimers;
}): SshOwnerRespawn {
  const delays = input.delaysMs ?? SSH_OWNER_RESPAWN_DELAYS_MS;
  const slowDelay = input.slowDelayMs ?? SSH_OWNER_SLOW_RETRY_MS;
  const timers = input.timers ?? nodeTimers;
  let attempt = 0;
  let disposed = false;
  let pending: unknown;
  let lastReason: string | undefined;
  const schedule = (slow = false) => {
    if (disposed || pending !== undefined) return;
    const delay = slow ? slowDelay : (delays[Math.min(attempt, delays.length - 1)] ?? 30_000);
    attempt += 1;
    pending = timers.set(() => {
      pending = undefined;
      if (!disposed) input.boot();
    }, delay);
  };
  const cancel = () => {
    if (pending !== undefined) timers.clear(pending);
    pending = undefined;
  };
  return {
    lost() {
      lastReason = undefined;
      schedule();
    },
    opened() {
      attempt = 0;
      lastReason = undefined;
      cancel();
    },
    failed(reason) {
      const changed = reason !== lastReason;
      lastReason = reason;
      schedule(reason !== undefined && SLOW_RETRY_REASONS.has(reason));
      return changed;
    },
    dispose() {
      disposed = true;
      cancel();
    },
  };
}

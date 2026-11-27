/**
 * Per-target connection state machine on the owner session (the readiness barrier).
 *
 * | Phase             | Requests                                                         |
 * | ----------------- | ---------------------------------------------------------------- |
 * | `idle`            | The next request starts the ready handshake (→ `connecting`).    |
 * | `connecting`      | Every request, the first included, waits for the handshake.      |
 * | `connected`       | Sent through the session's FIFO queue.                           |
 * | `needsCredential` | One caller gets the shared prompt; the rest wait (bounded) for   |
 * |                   | the sign-in, trust or approval, then run.                        |
 * | `reconnecting`    | Waits while bounded reconnect attempts run.                      |
 * | `disconnected`    | Fails fast with one shared error until the user reconnects.      |
 *
 * The ready handshake is one dedicated dialling read (production: `listFolders` of the login
 * folder) with its own time limit. A reply proves the target is reachable even when it is an
 * ordinary refusal. Transport failures reconnect (3 attempts after 0.5, 2 and 5 s); each loop
 * carries an epoch so a reset during its backoff ends it. Every wait is bounded by a deadline,
 * the caller's `AbortSignal` and a waiter limit (`targetGate.wait.ts`), and a caller is
 * re-checked for abort right before its request starts. A request that was sent and lost its
 * connection runs again only when it is replay-safe; anything else fails once, typed
 * `connectionLostNotRetried`. Sessions without a handshake (fixtures) keep the earlier
 * semantics: the first request probes and failures are held briefly.
 *
 * @module sshOwnerPickerProof.client.session.targetGate
 */
import { isUnsentOwnerError, markUnsent } from "./sshOwnerPickerProof.client.session.queue.ts";
import {
  CAPACITY_CODE,
  CAPACITY_PAUSE_MAX_MS,
  CAPACITY_PAUSE_MS,
  gateCodeOf,
  isConnectionFailure,
  REPAIR_KINDS,
  RESOLVING_KINDS,
  TERMINAL_CODES,
  TRANSPORT_CODES,
  USER_ACTION_CODES,
} from "./sshOwnerPickerProof.client.session.targetGate.codes.ts";
import {
  type Barrier,
  type HandshakeAttempt,
  makeBarrier,
  runHandshakeAttempt,
  waitAtBarrier,
  yieldToEventLoop,
} from "./sshOwnerPickerProof.client.session.targetGate.wait.ts";
import { PickerProofOwnerError } from "./sshOwnerPickerProof.codec.wire.ts";

export { isConnectionFailure } from "./sshOwnerPickerProof.client.session.targetGate.codes.ts";

export type TargetGatePhase =
  | "idle"
  | "connecting"
  | "connected"
  | "needsCredential"
  | "reconnecting"
  | "disconnected";

export interface TargetGateChange {
  readonly phase: TargetGatePhase;
  readonly reason?: string;
  readonly attempt?: number;
}

export const GATE_HANDSHAKE_TIMEOUT_MS = 30_000;
/** One deadline per request for all of its waits (handshake, reconnect, sign-in, queue). */
export const GATE_REQUEST_DEADLINE_MS = 60_000;
export const GATE_CREDENTIAL_WAIT_MS = 60_000;
/** A delivered sign-in prompt not acted on this long is delivered again to the next caller. */
export const GATE_PROMPT_REARM_MS = 20_000;
/** After a handshake that never reached the owner (busy queue) or failed untyped. */
export const GATE_ATTEMPT_COOLDOWN_MS = 1_000;
export const GATE_MAX_WAITERS = 256;
/** Fixture sessions (no handshake) share a failure this long before the next probe. */
export const GATE_TRANSPORT_HOLD_MS = 5_000;
export const GATE_USER_ACTION_HOLD_MS = 30_000;
export const GATE_RECONNECT_DELAYS_MS: readonly number[] = [500, 2_000, 5_000];

export interface TargetGateOptions {
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** The dedicated dialling read; absent (fixtures): no handshake and no reconnects. */
  readonly handshake?: (attempt: HandshakeAttempt) => Promise<unknown>;
  readonly handshakeTimeoutMs?: number;
  readonly reconnectDelaysMs?: readonly number[];
  readonly requestDeadlineMs?: number;
  readonly credentialWaitMs?: number;
  readonly maxWaiters?: number;
  /** The session is closed: stop publishing and end reconnect loops. */
  readonly closed?: () => boolean;
  readonly onChange?: (change: TargetGateChange) => void;
}

export interface TargetGateRunOptions {
  readonly replaySafe?: boolean;
  readonly signal?: AbortSignal | undefined;
}

type State =
  /** `failure`: a handshake that never reached the owner, shared until `until`. */
  | {
      readonly phase: "idle";
      readonly failure?: { readonly error: unknown; readonly until: number };
    }
  | { readonly phase: "connected" }
  | {
      readonly phase: "connecting" | "reconnecting";
      readonly barrier: Barrier;
      readonly epoch: number;
    }
  | {
      readonly phase: "needsCredential";
      readonly error: unknown;
      readonly barrier: Barrier;
      deliveredAt: number | undefined;
      /** Fixture sessions: fail fast until then. */
      readonly until?: number;
    }
  | { readonly phase: "disconnected"; readonly error: unknown; readonly until?: number };

export interface TargetGate {
  /** `start` gets the time left of the request's single deadline (for its queue wait). */
  run<T>(
    kind: string,
    start: (remainingMs: number) => Promise<T>,
    options?: TargetGateRunOptions,
  ): Promise<T>;
  readonly state: () => TargetGatePhase;
  /** Manual Reconnect (or a new owner adopting the target): run the handshake afresh. */
  readonly reset: () => Promise<void>;
  /** A missed-heartbeat limit: reconnect (no-op unless connected). */
  readonly connectionLost: (reason: string) => void;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.());
const barrierOf = (state: State) => ("barrier" in state ? state.barrier : undefined);

/** Whether a repair verb's result makes the target usable (a final sign-in, not a round). */
function resolvesConnection(kind: string, result: unknown): boolean {
  if (!RESOLVING_KINDS.has(kind)) return false;
  const outcome = result as { kind?: unknown; value?: { unlocked?: unknown } } | undefined;
  if (outcome?.kind === "keyboardInteractivePrompt") return false;
  return !(outcome?.kind === "credentialState" && outcome.value?.unlocked === false);
}

export function makeTargetGate(options: TargetGateOptions = {}): TargetGate {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const delays = options.reconnectDelaysMs ?? GATE_RECONNECT_DELAYS_MS;
  const handshake = options.handshake;
  const closed = options.closed ?? (() => false);
  const maxWaiters = options.maxWaiters ?? GATE_MAX_WAITERS;
  const answerMs = options.handshakeTimeoutMs ?? GATE_HANDSHAKE_TIMEOUT_MS;
  let state: State = { phase: "idle" };
  let epoch = 0;
  let attempt: AbortController | undefined;

  const set = (next: State, reason?: string, step?: number) => {
    const previous = state;
    state = next;
    // Waiters behind a barrier that is being replaced re-read the new state at once.
    const before = barrierOf(previous);
    if (before && before !== barrierOf(next)) before.release();
    if (closed()) return;
    options.onChange?.({
      phase: next.phase,
      ...(reason === undefined ? {} : { reason }),
      ...(step === undefined ? {} : { attempt: step }),
    });
  };
  /** A new attempt supersedes the previous one: its loop stops and its queued request leaves. */
  const supersede = () => {
    attempt?.abort(new Error("superseded"));
    attempt = undefined;
    return ++epoch;
  };
  const tryHandshake = () => {
    attempt = new AbortController();
    return runHandshakeAttempt(handshake!, attempt, { answerMs, queueWaitMs: answerMs });
  };

  /** Settles a failed handshake, reconnect attempt or request into the next phase. */
  const settle = (error: unknown, delivered = false) => {
    if (closed()) return set({ phase: "idle" });
    const code = isUnsentOwnerError(error) ? undefined : gateCodeOf(error);
    // Never sent (a busy queue) or untyped: this attempt's waiters get the error, and the next
    // handshake waits a cooldown (no tight retry loop, ever).
    if (code === undefined)
      return set({ phase: "idle", failure: { error, until: now() + GATE_ATTEMPT_COOLDOWN_MS } });
    // An owner reply that is not a connection failure proves the target is reachable.
    if (!isConnectionFailure(error)) return set({ phase: "connected" });
    if (TRANSPORT_CODES.has(code)) {
      if (handshake) return void reconnect(code, error);
      return set({ phase: "disconnected", error, until: now() + GATE_TRANSPORT_HOLD_MS }, code);
    }
    if (TERMINAL_CODES.has(code)) return set({ phase: "disconnected", error }, code);
    set(
      {
        phase: "needsCredential",
        error,
        barrier: makeBarrier(),
        deliveredAt: delivered ? now() : undefined,
        ...(handshake ? {} : { until: now() + GATE_USER_ACTION_HOLD_MS }),
      },
      code,
    );
  };

  const connect = () => {
    const mine = supersede();
    const barrier = makeBarrier();
    set({ phase: "connecting", barrier, epoch: mine });
    return (async () => {
      try {
        await yieldToEventLoop();
        if (mine !== epoch || closed()) return;
        await tryHandshake();
        if (mine === epoch) set({ phase: "connected" });
      } catch (error) {
        if (mine === epoch) settle(error);
      } finally {
        barrier.release();
      }
    })();
  };

  async function reconnect(reason: string, cause?: unknown) {
    const mine = supersede();
    const barrier = makeBarrier();
    let lastError: unknown = cause ?? new PickerProofOwnerError("transportLost");
    try {
      for (const [index, delay] of delays.entries()) {
        if (mine !== epoch || closed()) return;
        set({ phase: "reconnecting", barrier, epoch: mine }, reason, index + 1);
        await sleep(delay);
        if (mine !== epoch || closed()) return; // superseded (a reset) or the session ended
        try {
          await tryHandshake();
          if (mine === epoch) set({ phase: "connected" });
          return;
        } catch (error) {
          lastError = error;
          const code = isUnsentOwnerError(error) ? undefined : gateCodeOf(error);
          if (code === undefined || !TRANSPORT_CODES.has(code)) {
            if (mine === epoch) settle(error);
            return;
          }
        }
      }
      if (mine === epoch)
        set({ phase: "disconnected", error: lastError }, gateCodeOf(lastError) ?? reason);
    } finally {
      barrier.release();
    }
  }

  const repair = async <T>(kind: string, start: () => Promise<T>) => {
    const result = await start();
    if (!resolvesConnection(kind, result)) return result;
    // An explicit Connect dialled the target itself (and ends any reconnect loop). A final
    // sign-in or a trusted key re-runs the handshake before buffered requests are released.
    if (kind === "connect") {
      supersede();
      set({ phase: "connected" });
    } else if (handshake) void connect();
    else set({ phase: "idle" });
    return result;
  };

  return {
    async run(kind, start, runOptions = {}) {
      // One deadline for every wait this request makes, whatever phases it passes through.
      const deadline = Date.now() + (options.requestDeadlineMs ?? GATE_REQUEST_DEADLINE_MS);
      const remaining = () => Math.max(0, deadline - Date.now());
      if (REPAIR_KINDS.has(kind)) return repair(kind, () => start(remaining()));
      const { signal } = runOptions;
      const waitFor = (
        barrier: Barrier,
        capMs = Number.POSITIVE_INFINITY,
        onTimeout?: () => unknown,
      ) =>
        waitAtBarrier(barrier, {
          waitMs: Math.min(remaining(), capMs),
          maxWaiters,
          signal,
          ...(onTimeout ? { onTimeout } : {}),
        });
      let resent = false;
      let capacityPauseMs = CAPACITY_PAUSE_MS;
      for (;;) {
        signal?.throwIfAborted();
        // A closed session admits nothing (typed, never sent: the next owner may run it).
        if (closed()) throw markUnsent(new PickerProofOwnerError("ownerUnavailable"));
        if (remaining() === 0) throw markUnsent(new PickerProofOwnerError("connectionTimedOut"));
        const current = state;
        if (current.phase === "disconnected") {
          if (current.until === undefined || now() < current.until) throw current.error;
          set({ phase: "idle" });
          continue;
        }
        if (current.phase === "needsCredential") {
          if (current.until !== undefined) {
            if (now() < current.until) throw current.error;
            set({ phase: "idle" });
            continue;
          }
          // One caller carries the prompt to the UI; the others wait for the sign-in. A prompt
          // that was not acted on in time is delivered again (it may have been dismissed).
          const stale =
            current.deliveredAt !== undefined && now() - current.deliveredAt > GATE_PROMPT_REARM_MS;
          if (current.deliveredAt === undefined || stale) {
            current.deliveredAt = now();
            throw current.error;
          }
          await waitFor(
            current.barrier,
            options.credentialWaitMs ?? GATE_CREDENTIAL_WAIT_MS,
            () => {
              current.deliveredAt = undefined; // the next caller re-opens the prompt
              return current.error;
            },
          );
          continue;
        }
        if (current.phase === "connecting" || current.phase === "reconnecting") {
          await waitFor(current.barrier);
          continue;
        }
        if (current.phase === "idle" && handshake) {
          // A failed attempt that never reached the owner is shared for a short cooldown.
          if (current.failure && now() < current.failure.until) throw current.failure.error;
          void connect();
          continue;
        }
        const probing = current.phase === "idle";
        const probe = probing ? makeBarrier() : undefined;
        if (probe) set({ phase: "connecting", barrier: probe, epoch: supersede() });
        try {
          // An interrupted caller's request never starts, however long it waited.
          signal?.throwIfAborted();
          const result = await start(remaining());
          if (state.phase === "connecting" || state.phase === "idle") set({ phase: "connected" });
          return result;
        } catch (error) {
          if (gateCodeOf(error) === CAPACITY_CODE && !isUnsentOwnerError(error)) {
            // Refused before it started (busy, not lost): wait for capacity, then run it again.
            if (probing && state.phase === "connecting") set({ phase: "connected" });
            if (remaining() <= capacityPauseMs) throw error;
            await sleep(capacityPauseMs);
            capacityPauseMs = Math.min(capacityPauseMs * 2, CAPACITY_PAUSE_MAX_MS);
            continue;
          }
          if (!isConnectionFailure(error) || isUnsentOwnerError(error)) {
            if (probing && state.phase === "connecting") set({ phase: "idle" });
            throw error;
          }
          const code = gateCodeOf(error)!;
          const reconnects = TRANSPORT_CODES.has(code) && handshake !== undefined;
          if (!reconnects) {
            // An attempt under way decides, or another caller carries this prompt: wait.
            const asked = state;
            const attempting = asked.phase === "reconnecting" || asked.phase === "connecting";
            const prompt =
              asked.phase === "needsCredential" && asked.deliveredAt !== undefined
                ? gateCodeOf(asked.error)
                : undefined;
            if (handshake && USER_ACTION_CODES.has(code) && (attempting || prompt === code))
              continue;
            // This caller receives the failure (and any prompt) itself.
            settle(error, true);
            throw error;
          }
          if (state.phase === "connected") void reconnect(code, error);
          if (resent) throw error;
          if (!runOptions.replaySafe) {
            // Sent and its connection dropped: say how the reconnect ended, never resend.
            const after = state;
            if (after.phase === "reconnecting") await waitFor(after.barrier).catch(() => undefined);
            const settled = state;
            if (settled.phase === "disconnected" || settled.phase === "needsCredential")
              throw settled.error;
            throw new PickerProofOwnerError("connectionLostNotRetried");
          }
          resent = true;
        } finally {
          probe?.release();
        }
      }
    },
    state: () => state.phase,
    async reset() {
      if (handshake) await connect();
      else set({ phase: "idle" });
    },
    connectionLost(reason) {
      if (state.phase === "connected" && handshake) void reconnect(reason);
    },
  };
}

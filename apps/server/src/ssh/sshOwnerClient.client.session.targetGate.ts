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
 * @module sshOwnerClient.client.session.targetGate
 */
import {
  isUnsentOwnerError,
  isWithdrawnRequest,
  markUnsent,
} from "./sshOwnerClient.client.session.queue.ts";
import {
  CAPACITY_CODES,
  CAPACITY_PAUSE_MAX_MS,
  CAPACITY_PAUSE_MS,
  gateCodeOf,
  isConnectionFailure,
  REPAIR_KINDS,
  TERMINAL_CODES,
  TRANSPORT_CODES,
  UNREACHABLE_CODES,
  USER_ACTION_CODES,
} from "./sshOwnerClient.client.session.targetGate.codes.ts";
import {
  type Barrier,
  makeBarrier,
  runHandshakeAttempt,
  waitAtBarrier,
  yieldToEventLoop,
} from "./sshOwnerClient.client.session.targetGate.wait.ts";
import {
  pauseFor,
  promptDetailsOf,
  promptOf,
  resolvesConnection,
  unsentReason,
} from "./sshOwnerClient.client.session.targetGate.helpers.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";

/** A user waiter woke because the prompt it waited behind went stale: re-read the state. */
const PROMPT_STALE = Symbol("promptStale");

export { isConnectionFailure } from "./sshOwnerClient.client.session.targetGate.codes.ts";

import {
  barrierOf,
  defaultSleep,
  FENCE_CODE,
  FENCE_START_KIND,
  GATE_ATTEMPT_COOLDOWN_MS,
  GATE_CREDENTIAL_WAIT_MS,
  GATE_HANDSHAKE_TIMEOUT_MS,
  GATE_MAX_WAITERS,
  GATE_PROMPT_REARM_MS,
  GATE_RECONNECT_DELAYS_MS,
  GATE_REQUEST_DEADLINE_MS,
  GATE_TRANSPORT_HOLD_MS,
  GATE_UNSAFE_LOSS_WAIT_MS,
  GATE_USER_ACTION_HOLD_MS,
  type State,
  type TargetGate,
  type TargetGateOptions,
} from "./sshOwnerClient.client.session.targetGate.types.ts";

export * from "./sshOwnerClient.client.session.targetGate.types.ts";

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
    // An attempt that never reached the owner settles the shown status too (it would otherwise
    // stay "Connecting…"); the gate itself stays idle and tries again after the cooldown.
    const failed = next.phase === "idle" && next.failure !== undefined;
    const prompt = next.phase === "needsCredential" ? promptOf(next.error) : undefined;
    const promptDetails =
      next.phase === "needsCredential" ? promptDetailsOf(next.error) : undefined;
    options.onChange?.({
      phase: failed ? "disconnected" : next.phase,
      ...(failed ? { reason: unsentReason(next.failure!.error) } : {}),
      ...(reason === undefined ? {} : { reason }),
      ...(step === undefined ? {} : { attempt: step }),
      ...(prompt === undefined ? {} : { prompt }),
      ...(promptDetails === undefined ? {} : { promptDetails }),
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

  /** The owner fenced the target: disconnected until a manual Reconnect (never "connected"). */
  const fence = (error: unknown) => {
    supersede();
    const described = options.describeFence?.(error) ?? error;
    set({ phase: "disconnected", error: described, fenced: true }, FENCE_CODE);
    return described;
  };

  /** Settles a failed handshake, reconnect attempt or request into the next phase. */
  const settle = (error: unknown, delivered = false) => {
    if (closed()) return set({ phase: "idle" });
    const code = isUnsentOwnerError(error) ? undefined : gateCodeOf(error);
    // The dialling read answered with the owner's fence: the target is not usable.
    if (code === FENCE_CODE) return void fence(error);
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
    // Unreachable: disconnected with its cause now, not after the request deadline.
    if (UNREACHABLE_CODES.has(code))
      return set({ phase: "disconnected", error, until: now() + GATE_TRANSPORT_HOLD_MS }, code);
    if (TERMINAL_CODES.has(code)) return set({ phase: "disconnected", error }, code);
    set(
      {
        phase: "needsCredential",
        error,
        barrier: makeBarrier(),
        deliveredAt: delivered ? now() : undefined,
        deliveries: delivered ? 1 : 0,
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
    let lastError: unknown = cause ?? new SshOwnerClientOwnerError("transportLost");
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
          // An unreachable host during a reconnect uses up the remaining attempts, then the
          // target ends disconnected with that cause (below).
          if (code === undefined || !(TRANSPORT_CODES.has(code) || UNREACHABLE_CODES.has(code))) {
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
      const deadline = now() + (options.requestDeadlineMs ?? GATE_REQUEST_DEADLINE_MS);
      const remaining = () => Math.max(0, deadline - now());
      if (REPAIR_KINDS.has(kind)) return repair(kind, () => start(remaining()));
      const { signal } = runOptions;
      const carriesPrompt = runOptions.carriesPrompt !== false;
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
        if (closed()) throw markUnsent(new SshOwnerClientOwnerError("ownerUnavailable"));
        if (remaining() === 0) throw markUnsent(new SshOwnerClientOwnerError("connectionTimedOut"));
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
          // One caller carries the prompt to the UI; the others wait for the sign-in. A stale
          // prompt (maybe dismissed), or one a sign-in surface asks for, is delivered again.
          const stale =
            current.deliveredAt !== undefined && now() - current.deliveredAt > GATE_PROMPT_REARM_MS;
          if (current.deliveredAt === undefined || stale || runOptions.promptsUser === true) {
            // Background work never takes the prompt: it fails, and the prompt stays for a user.
            if (!carriesPrompt)
              throw markUnsent(new SshOwnerClientOwnerError("credentialRequired"));
            current.deliveredAt = now();
            current.deliveries += 1;
            throw current.error;
          }
          const seen = current.deliveries;
          const credentialWaitMs = options.credentialWaitMs ?? GATE_CREDENTIAL_WAIT_MS;
          // A user's waiter never outlasts a stale prompt: it wakes and re-opens it (above).
          const untilStale = current.deliveredAt + GATE_PROMPT_REARM_MS - now();
          const rearms = carriesPrompt && untilStale < credentialWaitMs;
          await waitFor(
            current.barrier,
            rearms ? Math.max(0, untilStale) : credentialWaitMs,
            () => {
              if (rearms && remaining() > 0) return PROMPT_STALE;
              // Nobody signed in: the first user waiter to give up re-opens the prompt (it may
              // have been dismissed). Every other waiter fails with the real cause, a missing
              // sign-in (typed, never sent), never as a connection that "did not become ready".
              if (!carriesPrompt || current.deliveries !== seen)
                return markUnsent(new SshOwnerClientOwnerError("credentialRequired"));
              current.deliveredAt = now();
              current.deliveries += 1;
              return current.error;
            },
          ).catch((error: unknown) => {
            if (error !== PROMPT_STALE) throw error;
          });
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
          if (CAPACITY_CODES.has(gateCodeOf(error) ?? "") && !isUnsentOwnerError(error)) {
            // Refused before it started (busy, not lost): wait for capacity, then run it again.
            if (probing && state.phase === "connecting") set({ phase: "connected" });
            if (remaining() <= capacityPauseMs) throw error;
            await pauseFor(sleep, capacityPauseMs, signal);
            capacityPauseMs = Math.min(capacityPauseMs * 2, CAPACITY_PAUSE_MAX_MS);
            continue;
          }
          // Taken back from the queue unsent because the target stopped answering: wait at the
          // barrier for the reconnect, then run.
          if (isWithdrawnRequest(error)) continue;
          if (
            gateCodeOf(error) === FENCE_CODE &&
            !isUnsentOwnerError(error) &&
            (runOptions.replaySafe === true || kind === FENCE_START_KIND)
          )
            throw fence(error);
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
            // This caller receives the failure (and any prompt) itself; background work leaves
            // the prompt for the next user action.
            settle(error, carriesPrompt);
            if (!carriesPrompt && USER_ACTION_CODES.has(code))
              throw markUnsent(new SshOwnerClientOwnerError("credentialRequired"));
            throw error;
          }
          if (state.phase === "connected") void reconnect(code, error);
          if (resent) throw error;
          if (!runOptions.replaySafe) {
            // Sent and its connection dropped: say how the reconnect ended, never resend.
            const after = state;
            if (after.phase === "reconnecting")
              await waitFor(
                after.barrier,
                options.unsafeLossWaitMs ?? GATE_UNSAFE_LOSS_WAIT_MS,
              ).catch(() => undefined);
            const settled = state;
            if (settled.phase === "disconnected" || settled.phase === "needsCredential")
              throw settled.error;
            throw new SshOwnerClientOwnerError("connectionLostNotRetried");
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
    fenced: () => state.phase === "disconnected" && state.fenced === true,
    connectionLost(reason) {
      if (state.phase === "connected" && handshake) void reconnect(reason);
    },
  };
}

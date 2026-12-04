/**
 * Per-target connection wiring for one owner session: the connection gate, its heartbeat,
 * the published per-host state, and in-flight loss handling.
 *
 * - Every per-target request runs through the target's gate (single connect, buffered
 *   waiters, bounded reconnect, typed fail-fast) and, once admitted, the session queue.
 * - A production session pings each idle connected target (`listTerminalShells`, a
 *   read-only command over the existing master that never dials) and reconnects with a
 *   dialling read (`listFolders` of the login directory).
 * - If the session itself is lost while a request was in flight, a replay-safe request is
 *   marked so the production layer runs it once on the respawned owner; any other request
 *   fails once, typed `connectionLostNotRetried`.
 *
 * @module sshOwnerClient.client.session.targetConnection
 */
import { setTimeout as delay } from "node:timers/promises";

import { publishSshTargetPhase } from "./sshConnectionStates.ts";
import { isPromptSignal } from "./sshOwnerBackground.ts";
import {
  HEARTBEAT_INTERVAL_MS,
  makeTargetHeartbeat,
  type TargetHeartbeat,
} from "./sshOwnerClient.client.session.heartbeat.ts";
import { classifyListTimeout } from "./sshOwnerClient.client.session.listTimeout.ts";
import { hostFenceError } from "./sshOwnerClient.client.session.targetGate.helpers.ts";
import { isUnsentOwnerError, markUnsent } from "./sshOwnerClient.client.session.queue.ts";
import {
  dialFailureOf,
  gateCodeOf,
  isReplaySafe,
} from "./sshOwnerClient.client.session.targetGate.codes.ts";
import { makeTargetGate, type TargetGate } from "./sshOwnerClient.client.session.targetGate.ts";
import type { SshOwnerClientOperation } from "./sshOwnerClient.codec.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";

interface Entry {
  readonly gate: TargetGate;
  readonly heartbeat: TargetHeartbeat | undefined;
  /** Last request for this target (heartbeats stop, then the entry goes, once idle). */
  lastUsed: number;
}

/** A target with no request this long is no longer pinged. */
export const HEARTBEAT_IDLE_MS = 10 * 60_000;
/** How often a handshake asks again while the target's dial is still under way. */
export const DIAL_POLL_MS = 250;
/** A target idle this long (and settled) is forgotten; its next request handshakes again. */
export const ENTRY_EVICT_MS = 30 * 60_000;

export interface SendOptions {
  readonly signal?: AbortSignal | undefined;
  readonly onDispatch?: (() => void) | undefined;
  readonly interactive?: boolean | undefined;
}

export interface SessionTargetConnectionsInput {
  /** Production (multi-target) sessions handshake, reconnect, ping and publish; fixtures don't. */
  readonly production: boolean;
  readonly closed: () => boolean;
  /** Sends one operation for `targetId` through the session queue (prompt errors converted). */
  readonly send: (
    targetId: string,
    operation: SshOwnerClientOperation,
    options?: SendOptions,
  ) => Promise<unknown>;
  readonly heartbeatIntervalMs?: number;
  /**
   * Takes a target's waiting (unsent) requests back from the shared queue when it starts to
   * reconnect, so they wait at its gate instead of each blocking every other host's requests.
   */
  readonly withdraw?: (targetId: string) => void;
  readonly now?: () => number;
}

/** Terminal input, output replay and status: the interactive queue lane. */
const INTERACTIVE_KINDS: ReadonlySet<string> = new Set([
  "proofTerminalInput",
  "proofTerminalResize",
  "proofTerminalReplay",
  "proofTerminalStatus",
]);
export const isInteractiveOperation = (operation: SshOwnerClientOperation) =>
  INTERACTIVE_KINDS.has(operation.kind);

export function makeSessionTargetConnections(input: SessionTargetConnectionsInput) {
  const now = input.now ?? Date.now;
  const entries = new Map<string, Entry>();
  let timer: ReturnType<typeof setInterval> | undefined;
  // A closed session's gates stay silent: the next owner's session publishes for the host.
  const publish: typeof publishSshTargetPhase = (targetId, change) => {
    if (!input.closed()) publishSshTargetPhase(targetId, change);
  };

  const entryFor = (targetId: string): Entry => {
    const existing = entries.get(targetId);
    if (existing) return existing;
    if (!input.production) {
      const entry = { gate: makeTargetGate(), heartbeat: undefined, lastUsed: now() };
      entries.set(targetId, entry);
      return entry;
    }
    const gate = makeTargetGate({
      // The ready handshake and every reconnect attempt: one dialling read, in the interactive
      // lane, timed from dispatch and withdrawn from the queue when its attempt ends.
      // A dial that timed out (`listTimedOut`) never reached the host: not an answer.
      // A dial still under way answers `targetConnecting` at once (the owner never holds the
      // shared pipe for it): poll again until it settles, within the attempt's own bounds.
      handshake: async ({ signal, onDispatch }) => {
        for (;;) {
          try {
            return await input.send(
              targetId,
              { kind: "listFolders" },
              { signal, onDispatch, interactive: true },
            );
          } catch (error: unknown) {
            if (gateCodeOf(error) !== "targetConnecting" || signal.aborted)
              throw dialFailureOf("listFolders", error);
            await delay(DIAL_POLL_MS, undefined, { ref: false });
          }
        }
      },
      closed: input.closed,
      describeFence: () => hostFenceError(),
      onChange: (change) => {
        if (change.phase === "reconnecting" && change.attempt === 1) input.withdraw?.(targetId);
        publish(targetId, change);
      },
    });
    const heartbeat = makeTargetHeartbeat({
      gate,
      now,
      ping: (signal, onDispatch) =>
        gate.run(
          "listTerminalShells",
          () => input.send(targetId, { kind: "listTerminalShells" }, { signal, onDispatch }),
          // A heartbeat is background work: it never takes the sign-in prompt.
          { replaySafe: true, signal, carriesPrompt: false },
        ),
      onMissed: (missed) =>
        publish(targetId, { phase: "heartbeatMissed", missedHeartbeats: missed }),
      onRecovered: () => publish(targetId, { phase: "connected" }),
    });
    const entry = { gate, heartbeat, lastUsed: now() };
    entries.set(targetId, entry);
    if (!timer) {
      timer = setInterval(sweep, input.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS);
      timer.unref?.();
    }
    return entry;
  };

  /** Pings recently used targets only, and forgets long-idle settled ones. */
  function sweep() {
    if (input.closed()) return;
    for (const [targetId, entry] of entries) {
      const idle = now() - entry.lastUsed;
      const settled = !["connecting", "reconnecting"].includes(entry.gate.state());
      if (idle >= ENTRY_EVICT_MS && settled && !entry.heartbeat?.outstanding()) {
        entries.delete(targetId);
        continue;
      }
      if (idle < HEARTBEAT_IDLE_MS) void entry.heartbeat?.tick();
    }
  }
  /** A request lost with its session: resend a read on the next owner, never anything else. */
  const lostInFlight = (error: unknown, operation: SshOwnerClientOperation) => {
    if (
      !input.closed() ||
      !(error instanceof SshOwnerClientOwnerError) ||
      error.code !== "ownerUnavailable" ||
      isUnsentOwnerError(error)
    )
      return error;
    return isReplaySafe(operation)
      ? markUnsent(error)
      : new SshOwnerClientOwnerError("connectionLostNotRetried");
  };

  return {
    /** Runs `start` (the admitted request) for `targetId` behind its connection gate. */
    run<T>(
      targetId: string,
      operation: SshOwnerClientOperation,
      start: (remainingMs: number) => Promise<T>,
      signal?: AbortSignal,
      /** Background work (polls, monitors, re-probes): never takes the sign-in prompt. */
      background = false,
    ): Promise<T> {
      const entry = entryFor(targetId);
      entry.lastUsed = now();
      const { gate, heartbeat } = entry;
      return gate.run(
        operation.kind,
        async (remainingMs) => {
          try {
            const result = await start(remainingMs);
            heartbeat?.noteTraffic();
            return result;
          } catch (error) {
            // A timed-out folder list is a loss only if the host also misses a ping.
            const failure = await classifyListTimeout(
              operation.kind,
              error,
              (attempt) =>
                input.send(
                  targetId,
                  { kind: "listTerminalShells" },
                  { ...attempt, interactive: true },
                ),
              () => gate.state() === "connected",
              signal,
            );
            throw lostInFlight(failure, operation);
          }
        },
        {
          replaySafe: isReplaySafe(operation),
          signal,
          carriesPrompt: !background,
          // The user's sign-in surface (`sshOwnerBackground`) gets an open prompt at once.
          promptsUser: isPromptSignal(signal),
        },
      );
    },
    /** Manual Reconnect: publish `connecting`, run the handshake, publish its outcome. */
    reset(targetId: string): Promise<void> {
      // A fenced host's handshake is its first request since the fence (every other one is
      // held here): the owner confirms the unconfirmed terminal's reap on it, or keeps it.
      return entryFor(targetId).gate.reset();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
    /** Test support: run one heartbeat/eviction sweep now. */
    sweepForTest: () => sweep(),
    size: () => entries.size,
  };
}

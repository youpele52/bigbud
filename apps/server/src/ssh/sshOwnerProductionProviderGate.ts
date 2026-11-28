import type { PickerProofProductionProviderClient } from "./sshOwnerPickerProof.client.productionProvider.ts";
import type { ProviderLeaseScope } from "./sshOwnerPickerProof.codec.providerLease.ts";

/**
 * Keeps the dialog's provider availability probe from disturbing a session start.
 *
 * The owner's `probe_provider` verb always arms (it first disarms the probed scope, then re-arms
 * it on a recognized version) and keeps at most 16 armed scopes per target, oldest forgotten
 * first. The verb has no "do not arm" option. A dialog probe that overlaps a session's
 * probe-then-open can therefore disarm the session's scope, or evict it, and the session's
 * open is refused.
 *
 * So, per target, inside this backend process:
 * - a session's probe takes a shared hold that lasts until its lease open settles. It is
 *   released at once when the probe fails or reports a non-zero exit, and after
 *   `SESSION_HOLD_MS` at most if no open follows (an aborted start);
 * - the dialog probe runs exclusively. It waits for every in-flight hold, and new session
 *   probes wait for it to finish (bounded by the owner's own probe deadlines).
 * Session starts never wait for each other, as before. The owner is per backend, so no other
 * process shares these armed scopes.
 *
 * @module sshOwnerProductionProviderGate
 */
export const SESSION_HOLD_MS = 30_000;

interface TargetGate {
  holds: number;
  exclusive: Promise<void> | undefined;
  readonly idle: Array<() => void>;
}

const gates = new Map<string, TargetGate>();

function gateFor(targetId: string): TargetGate {
  let gate = gates.get(targetId);
  if (!gate) {
    gate = { holds: 0, exclusive: undefined, idle: [] };
    gates.set(targetId, gate);
  }
  return gate;
}

function settle(targetId: string, gate: TargetGate) {
  if (gate.holds > 0) return;
  for (const wake of gate.idle.splice(0)) wake();
  if (!gate.exclusive && gates.get(targetId) === gate) gates.delete(targetId);
}

interface SessionHold {
  readonly release: () => void;
  readonly released: () => boolean;
}

async function acquireSessionHold(targetId: string): Promise<SessionHold> {
  let gate = gateFor(targetId);
  // A finished exclusive probe may have dropped this gate object and a new one may hold the
  // target now: re-read the target's current gate after every wait.
  while (gate.exclusive) {
    await gate.exclusive;
    gate = gateFor(targetId);
  }
  gate.holds += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    clearTimeout(timer);
    gate.holds -= 1;
    settle(targetId, gate);
  };
  const timer = setTimeout(release, SESSION_HOLD_MS);
  timer.unref?.();
  return { release, released: () => released };
}

/** Runs the dialog's availability probe with no session probe-then-open in flight. */
export async function runExclusiveProviderProbe<T>(
  targetId: string,
  probe: () => Promise<T>,
): Promise<T> {
  let gate = gateFor(targetId);
  while (gate.exclusive) {
    await gate.exclusive;
    gate = gateFor(targetId);
  }
  let finish!: () => void;
  gate.exclusive = new Promise<void>((resolve) => (finish = resolve));
  try {
    while (gate.holds > 0) await new Promise<void>((resolve) => gate.idle.push(resolve));
    return await probe();
  } finally {
    gate.exclusive = undefined;
    finish();
    settle(targetId, gate);
  }
}

const scopeKey = (scope: ProviderLeaseScope) =>
  JSON.stringify([scope.provider, scope.cwd, scope.sessionFile ?? null, scope.codexHome ?? null]);

/** The session-start view of a target's provider client: probes hold until their open settles. */
export function gateSessionProviderClient(
  client: PickerProofProductionProviderClient,
  targetId: string,
): PickerProofProductionProviderClient {
  const pending = new Map<string, Array<SessionHold>>();
  // Oldest live hold for this scope; holds already released by their timeout are skipped.
  const releaseOne = (key: string) => {
    const queue = pending.get(key) ?? [];
    let hold = queue.shift();
    while (hold?.released()) hold = queue.shift();
    hold?.release();
    if (queue.length === 0) pending.delete(key);
  };
  return {
    async probeProvider(scope) {
      const hold = await acquireSessionHold(targetId);
      try {
        const result = await client.probeProvider(scope);
        if (result.code !== 0) hold.release();
        else {
          const key = scopeKey(scope);
          pending.set(key, [...(pending.get(key) ?? []), hold]);
        }
        return result;
      } catch (cause) {
        hold.release();
        throw cause;
      }
    },
    async openProviderLease(lease, scope) {
      try {
        return await client.openProviderLease(lease, scope);
      } finally {
        releaseOne(scopeKey(scope));
      }
    },
    providerLeaseStatus: (lease) => client.providerLeaseStatus(lease),
    closeProviderLease: (lease) => client.closeProviderLease(lease),
  };
}

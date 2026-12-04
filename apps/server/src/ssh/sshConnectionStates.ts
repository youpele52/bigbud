/**
 * Published SSH connection state per runtime target (one status per host for the UI).
 *
 * Owner sessions report per-descriptor transitions (`publishSshTargetPhase`); the
 * production lookup records which runtime ids (`ssh:<alias>`, structured ids) each
 * descriptor serves, so one transition updates every id the UI knows the host by. The
 * latest state per id survives an owner respawn: an owner loss moves every live target
 * to `reconnecting` until the new owner's first request for it settles. Subscribers get
 * the snapshot, then every change. Value-free: ids and owner codes only (a sign-in prompt's
 * structured details go to the subscribed client, never to traces or logs).
 *
 * @module sshConnectionStates
 */
import type {
  SshConnectionPhase,
  SshConnectionStateEvent,
} from "@bigbud/contracts/server/server.sshConnectionState";
import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails.ts";

export type { SshConnectionPhase, SshConnectionStateEvent };

const MAX_TARGETS = 512;
const runtimeIdsByDescriptor = new Map<string, Set<string>>();
const latest = new Map<string, SshConnectionStateEvent>();
const listeners = new Set<(event: SshConnectionStateEvent) => void>();

export interface SshTargetPhaseChange {
  readonly phase: SshConnectionPhase | "idle";
  readonly reason?: string;
  readonly attempt?: number;
  readonly missedHeartbeats?: number;
  /** `needsCredential`: the sign-in prompt's value-free message (the web reads its kind). */
  readonly prompt?: string;
  /** `needsCredential`: the prompt's structured details, for the client only (never logged). */
  readonly promptDetails?: SshErrorDetails;
}

function emit(
  executionTargetId: string,
  change: SshTargetPhaseChange & { phase: SshConnectionPhase },
) {
  const event: SshConnectionStateEvent = {
    executionTargetId,
    phase: change.phase,
    ...(change.reason === undefined ? {} : { reason: change.reason }),
    ...(change.attempt === undefined ? {} : { attempt: change.attempt }),
    ...(change.missedHeartbeats === undefined ? {} : { missedHeartbeats: change.missedHeartbeats }),
    ...(change.prompt === undefined ? {} : { prompt: change.prompt }),
    ...(change.promptDetails === undefined ? {} : { promptDetails: change.promptDetails }),
    updatedAt: new Date().toISOString(),
  };
  publish(event);
}

function publish(event: SshConnectionStateEvent) {
  const { executionTargetId } = event;
  const previous = latest.get(executionTargetId);
  if (
    previous?.phase === event.phase &&
    previous.reason === event.reason &&
    previous.attempt === event.attempt &&
    previous.missedHeartbeats === event.missedHeartbeats &&
    previous.prompt === event.prompt &&
    JSON.stringify(previous.promptDetails) === JSON.stringify(event.promptDetails)
  )
    return;
  latest.delete(executionTargetId);
  latest.set(executionTargetId, event);
  if (latest.size > MAX_TARGETS) latest.delete(latest.keys().next().value!);
  for (const listener of listeners) listener(event);
}

/** The production lookup resolved `runtimeId` to the descriptor named `descriptorId`. */
export function recordSshRuntimeTarget(descriptorId: string, runtimeId: string): void {
  let ids = runtimeIdsByDescriptor.get(descriptorId);
  if (!ids) {
    if (runtimeIdsByDescriptor.size >= MAX_TARGETS)
      runtimeIdsByDescriptor.delete(runtimeIdsByDescriptor.keys().next().value!);
    runtimeIdsByDescriptor.set(descriptorId, (ids = new Set()));
  }
  if (ids.has(runtimeId) || ids.size >= 16) return;
  ids.add(runtimeId);
  // A host already reached through another id (`ssh:vps` vs `ssh:host=vps&…`) publishes no
  // new transition for this one while its gate stays put, so it inherits the host's newest
  // state, unless its own (say, a failed manual reconnect) is newer still.
  let current: SshConnectionStateEvent | undefined;
  for (const id of ids) {
    const event = id === runtimeId ? undefined : latest.get(id);
    if (event && (!current || event.updatedAt >= current.updatedAt)) current = event;
  }
  const own = latest.get(runtimeId);
  if (current && (!own || own.updatedAt < current.updatedAt))
    publish({ ...current, executionTargetId: runtimeId, updatedAt: new Date().toISOString() });
}

const runtimeIdByDescriptor = new WeakMap<object, string>();

/**
 * Remembers which runtime id a resolved descriptor was resolved for. Every production
 * lookup resolves a fresh descriptor right before binding it, so a binding knows the id
 * the caller (and the UI) used, for example to name a sign-in prompt by it.
 */
export function tagDescriptorRuntimeId<D extends { readonly targetId: string }>(
  descriptor: D,
  runtimeId: string,
): D {
  runtimeIdByDescriptor.set(descriptor, runtimeId);
  recordSshRuntimeTarget(descriptor.targetId, runtimeId);
  return descriptor;
}

export const descriptorRuntimeId = (descriptor: object): string | undefined =>
  runtimeIdByDescriptor.get(descriptor);

/** An owner session's transition for one descriptor target. `idle` publishes nothing. */
export function publishSshTargetPhase(descriptorId: string, change: SshTargetPhaseChange): void {
  if (change.phase === "idle") return;
  const ids = runtimeIdsByDescriptor.get(descriptorId);
  const phase = change.phase;
  for (const id of ids ?? []) emit(id, { ...change, phase });
}

/** One runtime id's state, when no owner session can report it (a re-probe that failed). */
export function publishSshRuntimePhase(
  executionTargetId: string,
  change: SshTargetPhaseChange & { readonly phase: SshConnectionPhase },
): void {
  emit(executionTargetId, change);
}

/** The latest published phase for a runtime id. */
export const sshRuntimePhase = (executionTargetId: string) => latest.get(executionTargetId)?.phase;

/** The owner was lost: every target that was usable is reconnecting with the respawn. */
export function markSshTargetsReconnecting(reason = "ownerUnavailable"): void {
  // A snapshot: `emit` re-inserts each id, so iterating the live map would revisit it.
  for (const [id, event] of Array.from(latest)) {
    if (event.phase !== "disconnected" && event.phase !== "needsCredential")
      emit(id, { phase: "reconnecting", reason });
  }
}

/** No owner came back in time: reconnecting targets are disconnected. */
export function markSshTargetsDisconnected(reason = "ownerUnavailable"): void {
  for (const [id, event] of Array.from(latest))
    if (event.phase === "reconnecting") emit(id, { phase: "disconnected", reason });
}

/** Runtime ids currently `reconnecting` (to re-probe on a new owner). */
export function reconnectingSshTargets(): string[] {
  return [...latest.values()]
    .filter((e) => e.phase === "reconnecting")
    .map((e) => e.executionTargetId);
}

export function sshConnectionSnapshot(): SshConnectionStateEvent[] {
  return [...latest.values()];
}

export function subscribeSshConnectionStates(
  listener: (event: SshConnectionStateEvent) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Test-only reset. */
export function resetSshConnectionStatesForTest(): void {
  runtimeIdsByDescriptor.clear();
  latest.clear();
  listeners.clear();
}

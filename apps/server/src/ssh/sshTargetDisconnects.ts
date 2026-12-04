/**
 * User-initiated disconnects for SSH execution targets.
 *
 * A disconnected target is a deliberate, sticky network loss: every SSH spawn
 * or connection attempt for it fails fast with `RemoteTargetDisconnectedError`
 * before any local or network probe runs. The flag is persisted by the
 * configured store (SQLite in the server) and mirrored here so the guard stays
 * synchronous. Remote-agent reattach treats the error as a retryable transport
 * interruption, so remote work keeps waiting until the user connects again.
 *
 * The Rust SSH owner shares the same table and records an alias descriptor's
 * disconnect under the bare alias (`H2-Atlas-prod`), not the runtime id
 * (`ssh:host=H2-Atlas-prod&...`). A runtime id is therefore also disconnected by
 * the row of the owner target it resolves to, and a Connect clears both. Once the
 * descriptor resolver has run for a runtime id (`noteSshOwnerTargetId`), that exact
 * owner id is used, so an id overriding the alias's user, port or key is not
 * disconnected by the alias's row.
 */

import { parseSshExecutionTarget } from "./sshExecutionTarget.ts";

export const REMOTE_TARGET_DISCONNECTED_MESSAGE =
  "Remote workspace is disconnected. Connect it to continue.";
export const REMOTE_TARGET_DISCONNECTED_CODE = "REMOTE_TARGET_DISCONNECTED";

export class RemoteTargetDisconnectedError extends Error {
  readonly _tag = "RemoteTargetDisconnectedError";
  readonly code = REMOTE_TARGET_DISCONNECTED_CODE;

  constructor(readonly executionTargetId: string) {
    super(REMOTE_TARGET_DISCONNECTED_MESSAGE);
    this.name = "RemoteTargetDisconnectedError";
  }
}

export interface SshTargetDisconnectStore {
  /** Records the flag durably; must be idempotent for an already recorded target. */
  readonly persist: (executionTargetId: string, disconnectedAt: number) => Promise<void>;
  readonly remove: (executionTargetId: string) => Promise<void>;
}

const disconnectedTargets = new Set<string>();
/** Runtime id -> owner target id, as the descriptor resolver last resolved it. */
const ownerTargetIds = new Map<string, string>();
const pendingChanges = new Map<string, Promise<void>>();
let configuredStore: SshTargetDisconnectStore | undefined;

/**
 * Installs the durable store and replaces the in-memory flags with the loaded
 * ones. Without a store (tests and fixtures) flags are process-local only.
 */
export function configureSshTargetDisconnects(
  store: SshTargetDisconnectStore | undefined,
  loadedTargets: Iterable<string>,
): void {
  configuredStore = store;
  disconnectedTargets.clear();
  ownerTargetIds.clear();
  for (const target of loadedTargets) disconnectedTargets.add(target);
}

/** Detaches `store` if it is still the configured one; loaded flags stay in force. */
export function releaseSshTargetDisconnectStore(store: SshTargetDisconnectStore): void {
  if (configuredStore === store) configuredStore = undefined;
}

/**
 * Records the owner target id the descriptor resolver produced for `executionTargetId`
 * (the bare alias for an alias descriptor, the runtime id for a structured one).
 */
export function noteSshOwnerTargetId(executionTargetId: string, ownerTargetId: string): void {
  ownerTargetIds.set(executionTargetId, ownerTargetId);
}

/**
 * The owner id that may hold this runtime id's disconnect. A resolved id is exact. Before the
 * first resolve it is the alias the id names, unless it names an explicit key (an alias
 * override, as `overridesAlias` decides) or a password (on a direct alias its own structured
 * target, `sshOwnerProductionTargets.alias`); a user or port override, and a jump-routed
 * alias's password form, need the ssh_config facts, which only the resolver reads.
 */
function ownerAliasIdOf(executionTargetId: string): string | undefined {
  const resolved = ownerTargetIds.get(executionTargetId);
  if (resolved !== undefined) return resolved === executionTargetId ? undefined : resolved;
  const target = parseSshExecutionTarget(executionTargetId);
  const host = target?.host;
  return host === undefined ||
    host === executionTargetId ||
    host.startsWith("ssh:") ||
    target?.keyPath !== undefined ||
    target?.authMode === "password"
    ? undefined
    : host;
}

/** Every stored flag that disconnects this runtime id: its own and its owner alias's. */
function flagsFor(executionTargetId: string): ReadonlyArray<string> {
  if (disconnectedTargets.size === 0) return [];
  const alias = ownerAliasIdOf(executionTargetId);
  return [executionTargetId, ...(alias === undefined ? [] : [alias])].filter((id) =>
    disconnectedTargets.has(id),
  );
}

export function isSshTargetDisconnected(executionTargetId: string | null | undefined): boolean {
  return executionTargetId != null && flagsFor(executionTargetId).length > 0;
}

/** The guard every SSH spawn path runs first. Throws `RemoteTargetDisconnectedError`. */
export function assertSshTargetConnected(executionTargetId: string | null | undefined): void {
  if (isSshTargetDisconnected(executionTargetId)) {
    throw new RemoteTargetDisconnectedError(executionTargetId!);
  }
}

export function listDisconnectedSshTargets(): ReadonlyArray<string> {
  return [...disconnectedTargets].toSorted();
}

/** Serializes changes per target so a concurrent connect and disconnect cannot split store and memory. */
function serialized<A>(executionTargetId: string, change: () => Promise<A>): Promise<A> {
  const previous = pendingChanges.get(executionTargetId) ?? Promise.resolve();
  const result = previous.then(change);
  const settled = result.then(
    () => undefined,
    () => undefined,
  );
  pendingChanges.set(executionTargetId, settled);
  void settled.then(() => {
    if (pendingChanges.get(executionTargetId) === settled) pendingChanges.delete(executionTargetId);
  });
  return result;
}

/**
 * Persists the flag, then enforces it in memory. A persistence failure rejects
 * and leaves the target connected. Resolves `false` when it was already set.
 */
export function markSshTargetDisconnected(executionTargetId: string): Promise<boolean> {
  return serialized(executionTargetId, async () => {
    if (disconnectedTargets.has(executionTargetId)) return false;
    await configuredStore?.persist(executionTargetId, Date.now());
    disconnectedTargets.add(executionTargetId);
    return true;
  });
}

/**
 * Removes the durable flags (the runtime id's and its owner alias's), then lifts the
 * guard. A persistence failure rejects and leaves the target disconnected. Resolves
 * `false` when none was set.
 */
export function clearSshTargetDisconnected(executionTargetId: string): Promise<boolean> {
  return serialized(executionTargetId, async () => {
    const flags = flagsFor(executionTargetId);
    for (const flag of flags) {
      await configuredStore?.remove(flag);
      disconnectedTargets.delete(flag);
    }
    return flags.length > 0;
  });
}

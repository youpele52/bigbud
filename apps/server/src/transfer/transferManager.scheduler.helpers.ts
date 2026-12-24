import type { RemoteAgentTransferProxyShape } from "../remote-agent/remoteAgentTransferProxy.ts";
import { requestControl } from "./transferExecution.ts";
import { TransferJournalError, type TransferExecutionRow } from "./transferJournal.ts";
import { isSqlError } from "effect/sql/SqlError";
import { openLocalTransferLane, openRemoteTransferLane } from "./transferLane.ts";
import {
  openTransferReceiver,
  openTransferWorkspace,
  removeExistingTreeStage,
} from "./transferLane.session.ts";
import type { ResolvedTransferSpec } from "./transferResolvedSpec.ts";
import type {
  TransferExecutionJob,
  TransferManagerRuntime,
} from "./transferManager.scheduler.types.ts";
import { executionRowToResolvedSpec } from "./transferResolvedSpec.recovery.ts";
import { sshConnectionSnapshot, subscribeSshConnectionStates } from "../ssh/sshConnectionStates.ts";

export function disposeTransferScheduler(input: {
  readonly stopConnectionSubscription: (() => void) | undefined;
  readonly expiryTimer: ReturnType<typeof setInterval> | undefined;
  readonly aborts: ReadonlyMap<string, AbortController>;
}): void {
  input.stopConnectionSubscription?.();
  if (input.expiryTimer) clearInterval(input.expiryTimer);
  for (const controller of input.aborts.values()) controller.abort();
}

export function subscribeTransferConnections(onConnected: (targetId: string) => void): () => void {
  const stop = subscribeSshConnectionStates((event) => {
    if (event.phase === "connected") onConnected(event.executionTargetId);
  });
  for (const event of sshConnectionSnapshot()) {
    if (event.phase === "connected") onConnected(event.executionTargetId);
  }
  return stop;
}

export async function runPauseAll(
  list: () => Promise<ReadonlyArray<{ transferId: string; state: string }>>,
  pause: (transferId: string) => Promise<void>,
): Promise<void> {
  for (const snapshot of await list()) {
    if (["queued", "scanning", "running"].includes(snapshot.state))
      await pause(snapshot.transferId);
  }
}

export async function runBulkControl(
  list: () => Promise<ReadonlyArray<{ transferId: string; state: string }>>,
  run: (transferId: string) => Promise<void>,
  eligible: (state: string) => boolean,
): Promise<void> {
  for (const snapshot of await list()) {
    if (eligible(snapshot.state)) await run(snapshot.transferId);
  }
}

export function resumeAllTransfers(
  list: () => Promise<ReadonlyArray<{ transferId: string; state: string }>>,
  resume: (transferId: string) => Promise<void>,
  attachProxy: () => void,
): Promise<void> {
  attachProxy();
  return runBulkControl(list, resume, (state) => state === "paused");
}

export function cancelAllTransfers(
  list: () => Promise<ReadonlyArray<{ transferId: string; state: string }>>,
  cancel: (transferId: string) => Promise<void>,
  attachProxy: () => void,
): Promise<void> {
  attachProxy();
  return runBulkControl(list, cancel, (state) => !isTerminal(state));
}

export function targets(spec: ResolvedTransferSpec): ReadonlyArray<string> {
  const endpoints = [...spec.sources, spec.destination];
  return [
    ...new Set(
      endpoints.map((endpoint) =>
        endpoint.kind === "workspace" ? `remote:${endpoint.executionTargetId}` : "local",
      ),
    ),
  ];
}

export async function processTransferCleanup(
  dependencies: {
    readonly listJobs: () => Promise<ReadonlyArray<TransferExecutionRow>>;
    readonly listCleanup: (targetId: string) => Promise<ReadonlyArray<string>>;
    readonly removeCleanup: (targetId: string, transferId: string) => Promise<void>;
    readonly cleanupStage?: (
      spec: ResolvedTransferSpec,
      proxy: RemoteAgentTransferProxyShape,
      finished?: boolean,
    ) => Promise<boolean>;
  },
  targetId: string,
  proxy: RemoteAgentTransferProxyShape,
): Promise<void> {
  const rows = await dependencies.listJobs();
  for (const transferId of await dependencies.listCleanup(targetId)) {
    const row = rows.find((candidate) => candidate.transferId === transferId);
    if (
      !row ||
      (targetId === "local"
        ? row.destinationTargetId !== null
        : row.destinationTargetId !== targetId)
    )
      continue;
    const spec = executionRowToResolvedSpec(row);
    if (!spec) continue;
    const cleanup = dependencies.cleanupStage ?? cleanupTransferStage;
    if (await cleanup(spec, proxy).catch(() => false)) {
      await dependencies.removeCleanup(targetId, transferId);
    }
  }
}

export async function removeOwnedTransferFiles(
  dependencies: Parameters<typeof processTransferCleanup>[0] & {
    readonly list: () => Promise<
      ReadonlyArray<{ readonly transferId: string; readonly state: string }>
    >;
  },
  targetId: string,
  proxy: RemoteAgentTransferProxyShape,
): Promise<void> {
  const [jobs, snapshots] = await Promise.all([dependencies.listJobs(), dependencies.list()]);
  const states = new Map(snapshots.map((snapshot) => [snapshot.transferId, snapshot.state]));
  const pending = new Set(await dependencies.listCleanup(targetId));
  let incomplete = false;
  for (const row of jobs) {
    const state = states.get(row.transferId);
    const queued = pending.delete(row.transferId);
    if (!state || !isTerminal(state)) continue;
    if (
      (row.destinationTargetId ?? "local") !== targetId ||
      row.kind === "directSsh" ||
      row.placement !== "tree"
    ) {
      incomplete ||= queued;
      continue;
    }
    const finished = state === "done" || state === "doneWithWarnings";
    if (!queued && (!finished || row.kind !== "agent")) continue;
    const spec = executionRowToResolvedSpec(row);
    const cleanup = dependencies.cleanupStage ?? cleanupTransferStage;
    if (!spec || !(await cleanup(spec, proxy, finished).catch(() => false))) {
      incomplete = true;
      continue;
    }
    if (queued) await dependencies.removeCleanup(targetId, row.transferId);
  }
  if (incomplete || pending.size > 0) {
    throw new Error("Some owned transfer files could not be safely removed.");
  }
}

export function reserveTransferStart(
  cleaningTargets: ReadonlySet<string>,
  startingTargets: Map<string, number>,
  targetIds: ReadonlyArray<string>,
): () => void {
  if (targetIds.some((targetId) => cleaningTargets.has(targetId))) {
    throw new Error("Transfer target is temporarily closed for owned-file cleanup.");
  }
  for (const targetId of targetIds) {
    startingTargets.set(targetId, (startingTargets.get(targetId) ?? 0) + 1);
  }
  return () => {
    for (const targetId of targetIds) {
      const remaining = (startingTargets.get(targetId) ?? 1) - 1;
      if (remaining === 0) startingTargets.delete(targetId);
      else startingTargets.set(targetId, remaining);
    }
  };
}

export async function removeOwnedTransferFilesSafely(
  dependencies: Parameters<typeof removeOwnedTransferFiles>[0],
  targetId: string,
  proxy: RemoteAgentTransferProxyShape,
  locks: {
    readonly cleaningTargets: Set<string>;
    readonly connectingTargets: ReadonlySet<string>;
    readonly startingTargets: ReadonlyMap<string, number>;
  },
): Promise<void> {
  const lockKey = targetId === "local" ? "local" : `remote:${targetId}`;
  if (locks.cleaningTargets.has(lockKey) || locks.connectingTargets.has(targetId)) {
    throw new Error("Transfer target is busy with another maintenance operation.");
  }
  locks.cleaningTargets.add(lockKey);
  try {
    if ((locks.startingTargets.get(lockKey) ?? 0) > 0) {
      throw new Error("Transfer files cannot be removed while a transfer is starting.");
    }
    await removeOwnedTransferFiles(dependencies, targetId, proxy);
  } finally {
    locks.cleaningTargets.delete(lockKey);
  }
}

export function isTarget(row: TransferExecutionRow, targetId: string): boolean {
  return targetId === "local"
    ? row.sourceTargetId === null || row.destinationTargetId === null
    : row.sourceTargetId === targetId || row.destinationTargetId === targetId;
}

export function isTerminal(state: string): boolean {
  return ["done", "doneWithWarnings", "failed", "cancelled", "expired"].includes(state);
}

export function isFatal(error: unknown): boolean {
  if (error instanceof TransferJournalError && isSqlError(error.cause)) {
    const reason = error.cause.reason;
    // Effect 4.2 reports UNIQUE failures as UniqueViolation and other constraints as ConstraintError.
    if (reason._tag === "ConstraintError" || reason._tag === "UniqueViolation") return true;
    // node:sqlite exposes the SQLite extended result as errcode rather than errno.
    const raw = reason.cause;
    return (
      typeof raw === "object" &&
      raw !== null &&
      "errcode" in raw &&
      typeof raw.errcode === "number" &&
      (raw.errcode & 0xff) === 19
    );
  }
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  return [
    "INSUFFICIENT_SPACE",
    "TRANSFER_LIMIT",
    "INVALID_PATH",
    "SOURCE_CHANGED",
    "NOT_FOUND",
    "DIRECT_SSH_TOO_LARGE",
    "DIRECT_SSH_INTEGRITY",
    "DIRECT_SSH_SOURCE_CHANGED",
    "DIRECT_SSH_NEST_RACE",
    "DIRECT_SSH_HOST_TOOLS",
    "DIRECT_SSH_OWNER",
  ].includes(String((error as { code: unknown }).code));
}

export function makeTransferExecutionJob(
  id: string,
  runtime: TransferManagerRuntime,
): TransferExecutionJob {
  return {
    transferId: id,
    targetIds: targets(runtime.spec),
    expiresAt: runtime.expiresAt,
    retryAt: Date.now(),
    attempts: Math.max(0, runtime.runs - 1),
  };
}

export async function cleanupTransferStage(
  spec: ResolvedTransferSpec,
  proxy: RemoteAgentTransferProxyShape,
  finished = false,
): Promise<boolean> {
  if (finished && spec.placement !== "tree") return false;
  const lane =
    spec.destination.kind === "workspace"
      ? await openRemoteTransferLane(proxy, spec.destination.executionTargetId)
      : await openLocalTransferLane();
  try {
    const session = await openTransferWorkspace(
      lane,
      spec.destination,
      spec.transferId,
      "receiver",
      undefined,
      spec.placement === "terminalStaging",
    );
    if (finished) return await removeExistingTreeStage(session, spec.transferId);
    await openTransferReceiver(session, spec, true);
    const response = await requestControl(lane, Buffer.from(spec.transferId, "hex"), 4);
    return !response.value.errorCode;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "TRANSFER_UNKNOWN";
  } finally {
    await lane.close();
  }
}

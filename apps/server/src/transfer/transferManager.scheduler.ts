import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { RemoteAgentTransferProxyShape } from "../remote-agent/remoteAgentTransferProxy.ts";
import type { TransferJobEvent, TransferJobTransition } from "./transferJob.state.ts";
import { TransferScheduler } from "./transferScheduler.ts";
import type {
  TransferExecutionJob,
  TransferManagerRuntime as Runtime,
  TransferManagerSchedulerDependencies,
} from "./transferManager.scheduler.types.ts";
import { cancelExecution, pauseExecution } from "./transferExecution.control.ts";
import { runTransferExecution, type TransferExecutionLanes } from "./transferExecution.ts";
import {
  disposeTransferScheduler,
  isFatal,
  isTarget,
  makeTransferExecutionJob,
  processTransferCleanup,
  removeOwnedTransferFilesSafely,
  reserveTransferStart,
  resumeAllTransfers,
  cancelAllTransfers,
  runPauseAll,
  subscribeTransferConnections,
  targets,
} from "./transferManager.scheduler.helpers.ts";
import type { DirectSshUploadCheckpoint } from "./transferJournal.directSshUpload.ts";
import type { ResolvedTransferSpec } from "./transferResolvedSpec.ts";
import { executionRowToResolvedSpec } from "./transferResolvedSpec.recovery.ts";
import { runDirectSshExecution } from "./directSsh/execution.ts";
import { localUploadReadFailure } from "./directSsh/errors.ts";
import {
  directSshCommitResult,
  loadTransferRuntime,
  reconnectAction,
  restoredTransferRuntime,
} from "./transferManager.recovery.ts";

export class TransferManagerScheduler {
  private readonly runtimes = new Map<string, Runtime>();
  private readonly lanes = new Map<string, TransferExecutionLanes>();
  private readonly aborts = new Map<string, AbortController>();
  private readonly connectingTargets = new Set<string>();
  private readonly cleaningTargets = new Set<string>();
  private readonly startingTargets = new Map<string, number>();
  private readonly scheduler: TransferScheduler<TransferExecutionJob>;
  private expiryTimer: ReturnType<typeof setInterval> | undefined;
  private expiring = false;
  private stopConnectionSubscription: (() => void) | undefined;
  private currentProxy: RemoteAgentTransferProxyShape | undefined;

  constructor(private readonly dependencies: TransferManagerSchedulerDependencies) {
    this.scheduler = new TransferScheduler({
      run: (job) => this.run(job),
      onRetry: (job, _retryAt, error) => this.onRetry(job, error),
      onExpired: (job) => {
        const runtime = this.runtimes.get(job.transferId);
        if (runtime) void this.change(job.transferId, runtime, { type: "expired" });
      },
    });
    this.expiryTimer = setInterval(() => void this.expire(), 60_000);
    this.expiryTimer.unref?.();
  }

  attachProxy(proxy?: RemoteAgentTransferProxyShape): void {
    if (proxy) this.currentProxy = proxy;
    this.stopConnectionSubscription ??= subscribeTransferConnections((targetId) => {
      void this.recoverTarget(targetId, this.currentProxy).catch(() => undefined);
    });
  }

  dispose(): void {
    this.scheduler.dispose();
    disposeTransferScheduler(this as unknown as Parameters<typeof disposeTransferScheduler>[0]);
    this.stopConnectionSubscription = undefined;
    this.expiryTimer = undefined;
  }

  async expire(): Promise<void> {
    if (this.expiring) return;
    this.expiring = true;
    try {
      const [jobs, snapshots] = await Promise.all([
        this.dependencies.listJobs(),
        this.dependencies.list(),
      ]);
      const states = new Map(snapshots.map((snapshot) => [snapshot.transferId, snapshot.state]));
      for (const job of jobs) {
        if (
          Date.parse(job.expiresAt) > Date.now() ||
          !["queued", "paused", "outcomeUnknown"].includes(states.get(job.transferId) ?? "")
        )
          continue;
        this.scheduler.remove(job.transferId);
        const runtime = this.runtimes.get(job.transferId);
        const spec = runtime?.spec ?? executionRowToResolvedSpec(job);
        if (spec?.kind === "directSsh" && states.get(job.transferId) !== "outcomeUnknown") {
          await this.dependencies.cancelDirectSshUploads?.(spec).catch(() => undefined);
        }
        if (runtime) await this.change(job.transferId, runtime, { type: "expired" });
        else await this.dependencies.transition(job.transferId, { type: "expired" });
      }
    } finally {
      this.expiring = false;
    }
  }

  async start(
    spec: ResolvedTransferSpec,
    proxy?: RemoteAgentTransferProxyShape,
  ): Promise<TransferSnapshot> {
    const releaseTargets = reserveTransferStart(
      this.cleaningTargets,
      this.startingTargets,
      targets(spec),
    );
    try {
      this.attachProxy(proxy);
      const availableProxy = proxy ?? this.currentProxy;
      if (spec.kind !== "directSsh" && !availableProxy) {
        throw new Error("Agent transfer proxy is unavailable.");
      }
      await this.expire();
      if (availableProxy) await processTransferCleanup(this.dependencies, "local", availableProxy);
      const snapshot = await this.dependencies.create(spec);
      const runtime: Runtime = {
        spec,
        ...(availableProxy ? { proxy: availableProxy } : {}),
        state: { state: snapshot.state },
        resume: false,
        runs: 0,
        expiresAt: Date.now() + 24 * 60 * 60 * 1_000,
      };
      this.runtimes.set(spec.transferId, runtime);
      this.scheduler.enqueue(makeTransferExecutionJob(spec.transferId, runtime));
      return snapshot;
    } finally {
      releaseTargets();
    }
  }

  async pause(transferId: string): Promise<void> {
    const existing = this.runtimes.get(transferId);
    if (!existing) {
      const snapshot = (await this.dependencies.list()).find(
        (item) => item.transferId === transferId,
      );
      if (snapshot?.state === "paused") return;
    }
    const runtime = existing ?? (await this.requireRuntime(transferId));
    if (!["queued", "scanning", "running"].includes(runtime.state.state)) return;
    await this.change(transferId, runtime, { type: "pause", reason: "user" });
    this.scheduler.suspend(transferId);
    const lanes = this.lanes.get(transferId);
    if (lanes) await pauseExecution(lanes);
    this.aborts.get(transferId)?.abort(new Error("Transfer paused by user."));
  }

  async resume(transferId: string, proxy?: RemoteAgentTransferProxyShape): Promise<void> {
    this.attachProxy(proxy);
    const runtime = await this.requireRuntime(transferId, proxy ?? this.currentProxy);
    if (runtime.state.state !== "paused") return;
    await this.change(transferId, runtime, { type: "resume" });
    runtime.resume = true;
    this.scheduler.resume(makeTransferExecutionJob(transferId, runtime));
  }

  async cancel(transferId: string, proxy?: RemoteAgentTransferProxyShape): Promise<void> {
    this.attachProxy(proxy);
    const runtime = await this.requireRuntime(transferId, proxy ?? this.currentProxy);
    await this.change(transferId, runtime, { type: "cancel" });
    this.scheduler.remove(transferId);
    const lanes = this.lanes.get(transferId);
    const cancelled = lanes ? await cancelExecution(lanes) : false;
    this.aborts.get(transferId)?.abort(new Error("Transfer cancelled by user."));
    const receiverTarget =
      runtime.spec.destination.kind === "workspace"
        ? runtime.spec.destination.executionTargetId
        : "local";
    if (runtime.spec.kind !== "directSsh" && !cancelled && receiverTarget) {
      await this.dependencies.enqueueCleanup(receiverTarget, transferId);
    }
    if (runtime.spec.kind === "directSsh") {
      await this.dependencies.cancelDirectSshUploads?.(runtime.spec);
    }
    await this.change(transferId, runtime, { type: "cancelAcknowledged" });
  }

  pauseAll = () => runPauseAll(this.dependencies.list, (id) => this.pause(id));

  resumeAll = (proxy?: RemoteAgentTransferProxyShape) =>
    resumeAllTransfers(
      this.dependencies.list,
      (id) => this.resume(id, proxy),
      () => this.attachProxy(proxy),
    );

  cancelAll = (proxy?: RemoteAgentTransferProxyShape) =>
    cancelAllTransfers(
      this.dependencies.list,
      (id) => this.cancel(id, proxy),
      () => this.attachProxy(proxy),
    );

  removeOwnedFiles = (targetId: string, proxy: RemoteAgentTransferProxyShape) =>
    removeOwnedTransferFilesSafely(
      this.dependencies,
      targetId,
      proxy,
      this as unknown as Parameters<typeof removeOwnedTransferFilesSafely>[3],
    );

  targetConnected(targetId: string, proxy?: RemoteAgentTransferProxyShape): Promise<void> {
    const recovery = this.recoverTarget(targetId, proxy ?? this.currentProxy);
    this.attachProxy(proxy);
    return recovery;
  }

  private async recoverTarget(
    targetId: string,
    availableProxy?: RemoteAgentTransferProxyShape,
  ): Promise<void> {
    const lockKey = `remote:${targetId}`;
    if (this.cleaningTargets.has(lockKey) || this.connectingTargets.has(targetId)) return;
    this.connectingTargets.add(targetId);
    try {
      await this.expire();
      if (availableProxy) await processTransferCleanup(this.dependencies, targetId, availableProxy);
      const jobs = await this.dependencies.listJobs();
      const snapshots = await this.dependencies.list();
      const snapshotById = new Map(snapshots.map((snapshot) => [snapshot.transferId, snapshot]));
      for (const row of jobs) {
        const snapshot = snapshotById.get(row.transferId);
        if (!snapshot || !isTarget(row, targetId)) continue;
        const action = reconnectAction(snapshot, this.runtimes.has(row.transferId));
        if (!action || (action !== "cancel" && Date.parse(row.expiresAt) <= Date.now())) continue;
        const spec = executionRowToResolvedSpec(row);
        if (!spec || (spec.kind !== "directSsh" && !availableProxy)) continue;
        if (action === "cancel") {
          await this.cancel(row.transferId, availableProxy);
          continue;
        }
        const runtime = restoredTransferRuntime(spec, availableProxy, snapshot, row.expiresAt);
        this.runtimes.set(row.transferId, runtime);
        if (action === "resume") await this.change(row.transferId, runtime, { type: "resume" });
        this.scheduler.resume(makeTransferExecutionJob(row.transferId, runtime));
      }
    } finally {
      this.connectingTargets.delete(targetId);
    }
  }

  private async run(job: TransferExecutionJob): Promise<void> {
    const runtime = this.runtimes.get(job.transferId);
    if (!runtime) throw new Error(`Transfer ${job.transferId} has no resolved execution spec.`);
    if (runtime.spec.kind === "directSsh" && runtime.state.state === "outcomeUnknown") {
      const snapshot = (await this.dependencies.list()).find(
        (item) => item.transferId === job.transferId,
      )!;
      await this.change(job.transferId, runtime, directSshCommitResult(snapshot));
      return;
    }
    const abort = new AbortController();
    this.aborts.set(job.transferId, abort);
    try {
      if (
        runtime.state.state === "paused" &&
        ["reconnecting", "interrupted"].includes(runtime.state.reason ?? "")
      ) {
        await this.change(job.transferId, runtime, { type: "resume" });
        runtime.resume = true;
      }
      const resume = runtime.resume || runtime.runs > 0;
      runtime.resume = false;
      runtime.runs += 1;
      const initialSnapshot = (await this.dependencies.list()).find(
        (snapshot) => snapshot.transferId === job.transferId,
      );
      const execute =
        this.dependencies.execute ??
        (runtime.spec.kind === "directSsh" ? runDirectSshExecution : runTransferExecution);
      if (runtime.spec.kind !== "directSsh" && !runtime.proxy) {
        throw new Error("Agent transfer proxy is unavailable.");
      }
      await execute({
        spec: runtime.spec,
        resume,
        ...(initialSnapshot ? { initialSnapshot } : {}),
        reconcileUnknown: runtime.state.state === "outcomeUnknown",
        ...(runtime.proxy ? { proxy: runtime.proxy } : {}),
        signal: abort.signal,
        callbacks: {
          transition: async (event) => {
            if (
              event.type === "entriesSettled" &&
              ["paused", "cancelling", "cancelled", "expired"].includes(runtime.state.state)
            ) {
              throw new Error("Transfer was stopped before finalization.");
            }
            if (event.type === "entriesSettled" && event.hasWarnings) {
              await this.dependencies.saveResults(
                job.transferId,
                [],
                event.warnings ?? [
                  { code: "ENTRY_WARNINGS", message: "Some entries were skipped or failed." },
                ],
              );
            }
            await this.change(job.transferId, runtime, event);
          },
          progress: (sample) => this.dependencies.progress(job.transferId, sample),
          publish: (published, hasWarnings, warnings) =>
            this.dependencies.saveResults(
              job.transferId,
              published,
              warnings ??
                (hasWarnings
                  ? [{ code: "ENTRY_WARNINGS", message: "Some entries were skipped or failed." }]
                  : []),
            ),
          lanes: (lanes) => {
            if (lanes) this.lanes.set(job.transferId, lanes);
            else this.lanes.delete(job.transferId);
          },
          ...(runtime.spec.kind === "directSsh" &&
          this.dependencies.loadDirectSshUpload &&
          this.dependencies.saveDirectSshUpload &&
          this.dependencies.clearDirectSshUpload
            ? {
                directSshUpload: {
                  load: (entryIndex: number) =>
                    this.dependencies.loadDirectSshUpload!(job.transferId, entryIndex),
                  save: (checkpoint: DirectSshUploadCheckpoint) =>
                    this.dependencies.saveDirectSshUpload!(job.transferId, checkpoint),
                  clear: (entryIndex: number) =>
                    this.dependencies.clearDirectSshUpload!(job.transferId, entryIndex),
                },
              }
            : {}),
        },
      });
      if (runtime.state.state === "outcomeUnknown") {
        throw new Error("Commit outcome remains unknown; reconcile after reconnect.");
      }
    } finally {
      this.aborts.delete(job.transferId);
    }
  }

  private async onRetry(job: TransferExecutionJob, error: unknown): Promise<void> {
    const runtime = this.runtimes.get(job.transferId);
    if (!runtime) return;
    const localFailure = localUploadReadFailure(runtime.spec, error);
    if (localFailure || isFatal(error)) {
      this.scheduler.remove(job.transferId);
      if (runtime.spec.kind === "directSsh") {
        await this.dependencies.cancelDirectSshUploads?.(runtime.spec).catch(() => undefined);
      }
      await this.change(job.transferId, runtime, {
        type: "failed",
        reason: localFailure ?? (error instanceof Error ? error.message : String(error)),
      });
      return;
    }
    const reason = error instanceof Error ? error.message : "Transfer lane unavailable.";
    if (runtime.state.state === "queued") {
      await this.change(job.transferId, runtime, { type: "laneUnavailable", reason });
    } else if (runtime.state.state === "scanning" || runtime.state.state === "running") {
      await this.change(job.transferId, runtime, { type: "pause", reason: "reconnecting" });
      runtime.resume = true;
    } else if (runtime.state.state === "finalizing") {
      await this.change(job.transferId, runtime, { type: "commitOutcomeUnknown" });
    }
  }

  private async requireRuntime(
    transferId: string,
    proxy?: RemoteAgentTransferProxyShape,
  ): Promise<Runtime> {
    let runtime = this.runtimes.get(transferId);
    if (runtime) return runtime;
    runtime = await loadTransferRuntime(this.dependencies, transferId, proxy);
    this.runtimes.set(transferId, runtime);
    return runtime;
  }

  private async change(
    id: string,
    runtime: Runtime,
    event: TransferJobEvent,
  ): Promise<TransferJobTransition> {
    const transition = await this.dependencies.transition(id, event);
    runtime.state = transition;
    return transition;
  }
}

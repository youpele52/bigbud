import { TRANSFER_MAX_JOBS_PER_TARGET } from "@bigbud/contracts/transfer/transfer.limits.ts";

export interface ScheduledTransfer {
  readonly transferId: string;
  readonly targetIds: ReadonlyArray<string>;
  readonly expiresAt: number;
  readonly retryAt: number;
  readonly attempts: number;
}

export interface TransferSchedulerOptions<T extends ScheduledTransfer> {
  readonly capacityPerTarget?: number;
  readonly now?: () => number;
  readonly run: (job: T) => Promise<void>;
  readonly onRetry: (job: T, retryAt: number, error: unknown) => void | Promise<void>;
  readonly onExpired: (job: T) => void;
}

/** FIFO scheduler with per-target capacity and bounded exponential retry delay. */
export class TransferScheduler<T extends ScheduledTransfer> {
  private readonly queued = new Map<string, T>();
  private readonly active = new Map<string, T>();
  private readonly suspended = new Set<string>();
  private readonly pendingResume = new Map<string, T>();
  private pumping = false;
  private disposed = false;
  private wakeTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly capacity: number;
  private readonly now: () => number;

  constructor(private readonly options: TransferSchedulerOptions<T>) {
    this.capacity = options.capacityPerTarget ?? TRANSFER_MAX_JOBS_PER_TARGET;
    this.now = options.now ?? Date.now;
  }

  dispose(): void {
    this.disposed = true;
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    this.wakeTimer = undefined;
    this.queued.clear();
    this.pendingResume.clear();
    this.suspended.clear();
  }

  enqueue(job: T): void {
    if (this.disposed) return;
    if (!this.suspended.has(job.transferId) && !this.active.has(job.transferId)) {
      this.queued.set(job.transferId, job);
    }
    void this.pump();
  }

  remove(transferId: string): T | undefined {
    const job = this.queued.get(transferId);
    this.suspend(transferId);
    return job;
  }

  suspend(transferId: string): void {
    if (this.disposed) return;
    this.suspended.add(transferId);
    this.pendingResume.delete(transferId);
    if (this.queued.delete(transferId)) this.scheduleWake();
  }

  resume(job: T): void {
    if (this.disposed) return;
    this.suspended.delete(job.transferId);
    if (this.active.has(job.transferId)) this.pendingResume.set(job.transferId, job);
    else this.enqueue(job);
  }

  queuedJobs(): ReadonlyArray<T> {
    return [...this.queued.values()];
  }

  activeJobs(): ReadonlyArray<T> {
    return [...this.active.values()];
  }

  private hasCapacity(job: T): boolean {
    return job.targetIds.every(
      (targetId) =>
        [...this.active.values()].filter((active) => active.targetIds.includes(targetId)).length <
        this.capacity,
    );
  }

  private async pump(): Promise<void> {
    if (this.disposed || this.pumping) return;
    this.pumping = true;
    try {
      let started = true;
      while (started) {
        started = false;
        const now = this.now();
        for (const job of this.queued.values()) {
          if (job.expiresAt <= now) {
            this.queued.delete(job.transferId);
            this.options.onExpired(job);
            started = true;
            break;
          }
          if (job.retryAt > now || !this.hasCapacity(job)) continue;
          this.queued.delete(job.transferId);
          this.active.set(job.transferId, job);
          started = true;
          void this.execute(job);
          break;
        }
      }
    } finally {
      this.pumping = false;
      this.scheduleWake();
    }
  }

  private scheduleWake(): void {
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    this.wakeTimer = undefined;
    let next = Infinity;
    for (const job of this.queued.values()) {
      next = Math.min(next, job.expiresAt);
      if (this.hasCapacity(job)) next = Math.min(next, job.retryAt);
    }
    if (next === Infinity) return;
    this.wakeTimer = setTimeout(
      () => {
        this.wakeTimer = undefined;
        void this.pump();
      },
      Math.max(0, next - this.now()),
    );
    this.wakeTimer.unref?.();
  }

  private canRetry(job: T): boolean {
    return (
      !this.disposed &&
      !this.suspended.has(job.transferId) &&
      !this.pendingResume.has(job.transferId)
    );
  }

  private async execute(job: T): Promise<void> {
    try {
      await this.options.run(job);
    } catch (error) {
      if (this.canRetry(job)) {
        if (job.expiresAt <= this.now()) {
          this.options.onExpired(job);
        } else {
          const delay = Math.min(30_000, 1_000 * 2 ** Math.min(job.attempts, 5));
          const retryAt = this.now() + delay;
          const retry = { ...job, attempts: job.attempts + 1, retryAt } as T;
          await this.options.onRetry(retry, retryAt, error);
          if (this.canRetry(job)) this.queued.set(job.transferId, retry);
        }
      }
    } finally {
      this.active.delete(job.transferId);
      const resume = this.pendingResume.get(job.transferId);
      if (resume) {
        this.pendingResume.delete(job.transferId);
        this.enqueue(resume);
      }
      void this.pump();
    }
  }
}

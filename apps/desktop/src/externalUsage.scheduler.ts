import type { DesktopExternalUsageSummary } from "@bigbud/contracts/server/externalUsage.ts";
import type { ServerUsageRange } from "@bigbud/contracts/server/usage.ts";
import type { DesktopPreferencesStore } from "./window/desktopPreferences.ts";

interface ScanLease {
  readonly preferences: DesktopPreferencesStore;
  readonly range: ServerUsageRange;
  readonly profileRoot?: () => Promise<string | undefined>;
}

interface ExternalUsageSchedulerOptions {
  readonly isEnabled: (preferences: DesktopPreferencesStore) => boolean;
  readonly isComplete: (range: ServerUsageRange) => boolean;
  readonly readBatch: (
    preferences: DesktopPreferencesStore,
    range: ServerUsageRange,
    profileRoot?: () => Promise<string | undefined>,
  ) => Promise<DesktopExternalUsageSummary>;
  readonly markPartial: (
    preferences: DesktopPreferencesStore,
    range: ServerUsageRange,
  ) => Promise<DesktopExternalUsageSummary | null>;
  readonly closeWorker: () => void;
}

export class ExternalUsageScanScheduler {
  private readonly leases = new Map<string, ScanLease>();
  private readonly listeners = new Set<
    (range: ServerUsageRange, summary: DesktopExternalUsageSummary) => void
  >();
  private readonly failures = new Map<ServerUsageRange, number>();
  private readonly pendingProgress = new Map<ServerUsageRange, DesktopExternalUsageSummary>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private progressTimer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;
  private workerActive = false;
  private lastRange: ServerUsageRange | null = null;
  private lastProgressAt = 0;

  constructor(private readonly options: ExternalUsageSchedulerOptions) {}

  hasLease(preferences: DesktopPreferencesStore, range: ServerUsageRange) {
    return [...this.leases.values()].some(
      (lease) => lease.preferences === preferences && lease.range === range,
    );
  }

  subscribe(listener: (range: ServerUsageRange, summary: DesktopExternalUsageSummary) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  setLease(
    preferences: DesktopPreferencesStore,
    leaseId: string,
    range: ServerUsageRange | null,
    profileRoot?: () => Promise<string | undefined>,
  ) {
    const previous = this.leases.get(leaseId);
    if (range === null || !this.options.isEnabled(preferences)) this.leases.delete(leaseId);
    else this.leases.set(leaseId, { preferences, range, ...(profileRoot ? { profileRoot } : {}) });
    if (previous && ![...this.leases.values()].some((lease) => lease.range === previous.range)) {
      this.pendingProgress.delete(previous.range);
      if (this.pendingProgress.size === 0 && this.progressTimer) {
        clearTimeout(this.progressTimer);
        this.progressTimer = null;
      }
    }
    if (this.leases.size === 0) {
      if (this.timer) clearTimeout(this.timer);
      if (this.progressTimer) clearTimeout(this.progressTimer);
      this.timer = null;
      this.progressTimer = null;
      this.pendingProgress.clear();
      this.closeWorkerIfActive();
    } else this.schedule();
  }

  reset() {
    this.leases.clear();
    this.failures.clear();
    this.pendingProgress.clear();
    if (this.timer) clearTimeout(this.timer);
    if (this.progressTimer) clearTimeout(this.progressTimer);
    this.timer = null;
    this.progressTimer = null;
    this.closeWorkerIfActive();
  }

  private closeWorkerIfActive() {
    if (!this.workerActive) return;
    this.workerActive = false;
    this.options.closeWorker();
  }

  private schedule(delay = 0) {
    if (this.timer || this.busy || this.leases.size === 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.runBatch();
    }, delay);
  }

  private publish(range: ServerUsageRange, summary: DesktopExternalUsageSummary) {
    const now = Date.now();
    const isFirst = this.lastProgressAt === 0;
    const isFinal = summary.scanComplete === true;
    const wait = 225 - (now - this.lastProgressAt);
    if (isFirst || isFinal || wait <= 0) {
      this.pendingProgress.delete(range);
      this.lastProgressAt = now;
      for (const listener of this.listeners) listener(range, summary);
      if (this.pendingProgress.size === 0 && this.progressTimer) {
        clearTimeout(this.progressTimer);
        this.progressTimer = null;
      }
      return;
    }
    this.pendingProgress.set(range, summary);
    if (this.progressTimer) return;
    this.progressTimer = setTimeout(() => {
      this.progressTimer = null;
      const latest = [...this.pendingProgress.entries()];
      this.pendingProgress.clear();
      this.lastProgressAt = Date.now();
      for (const [pendingRange, pendingSummary] of latest) {
        for (const listener of this.listeners) listener(pendingRange, pendingSummary);
      }
    }, wait);
  }

  private async runBatch() {
    if (this.busy || this.leases.size === 0) return;
    this.busy = true;
    let retryDelay = 0;
    let activeRange: ServerUsageRange | null = null;
    try {
      const ranges = [...new Set([...this.leases.values()].map((lease) => lease.range))].filter(
        (range) => !this.options.isComplete(range),
      );
      if (ranges.length === 0) return;
      const start = this.lastRange ? ranges.indexOf(this.lastRange) + 1 : 0;
      const ordered = [...ranges.slice(start), ...ranges.slice(0, start)];
      for (const range of ordered) {
        const lease = [...this.leases.values()].find((item) => item.range === range);
        if (!lease) continue;
        activeRange = range;
        this.lastRange = range;
        this.workerActive = true;
        const summary = await this.options.readBatch(lease.preferences, range, lease.profileRoot);
        this.failures.delete(range);
        if ([...this.leases.values()].some((item) => item.range === range)) {
          this.publish(range, summary);
        }
        break;
      }
    } catch {
      // Bound repeated infrastructure failures instead of spinning a zero-delay retry loop.
      if (activeRange) {
        const failures = (this.failures.get(activeRange) ?? 0) + 1;
        this.failures.set(activeRange, failures);
        if (failures >= 3) {
          const lease = [...this.leases.values()].find((item) => item.range === activeRange);
          const partial = lease
            ? await this.options.markPartial(lease.preferences, activeRange).catch(() => null)
            : null;
          if (partial) this.publish(activeRange, partial);
        } else retryDelay = 150 * failures;
      }
    } finally {
      this.busy = false;
      const hasPending = [...new Set([...this.leases.values()].map((lease) => lease.range))].some(
        (range) => !this.options.isComplete(range),
      );
      if (this.leases.size === 0 || !hasPending) this.closeWorkerIfActive();
      else this.schedule(retryDelay);
    }
  }
}

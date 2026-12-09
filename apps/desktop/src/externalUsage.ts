import * as os from "node:os";
import type { DesktopExternalUsageSummary } from "@bigbud/contracts/server/externalUsage.ts";
import type { ServerUsageRange } from "@bigbud/contracts/server/usage.ts";
import type { DesktopPreferencesStore } from "./window/desktopPreferences.ts";
import { readExternalUsageSources, type ExternalUsageSourceScan } from "./externalUsage.sources.ts";
import { buildExternalUsageSummary } from "./externalUsage.summary.ts";
import { mergeExternalUsageSummaries } from "./externalUsage.summary.merge.ts";
import { ExternalUsageScanScheduler } from "./externalUsage.scheduler.ts";
import { buildOpenCodeProviderStatus } from "./externalUsage.opencode.status.ts";
import { createRangeScan, type RangeScan } from "./externalUsage.rangeScan.ts";
import {
  closeOpenCodeBatchWorker,
  readOpenCodeUsageBatch,
  resolveOpenCodeUsageRoots,
} from "./externalUsage.opencode.ts";

const approved = new WeakSet<DesktopPreferencesStore>();
const pending = new WeakMap<DesktopPreferencesStore, Promise<boolean>>();
let generation = 0;
let sourceSnapshot: ExternalUsageSourceScan | null = null;
const sourceBaseSummaries = new Map<
  ServerUsageRange,
  {
    summary: DesktopExternalUsageSummary["usage"];
    responseCount: number;
    providers: DesktopExternalUsageSummary["providers"];
    partial: boolean;
  }
>();
let sourceRead: Promise<ExternalUsageSourceScan> | null = null;
let scanQueue: Promise<void> = Promise.resolve();
let sourceGeneratedAt: Date | null = null;
let lastGeneratedAtMs = 0;
const rangeScans = new Map<ServerUsageRange, RangeScan>();
const rangeReads = new Map<ServerUsageRange, Promise<DesktopExternalUsageSummary>>();
const refreshReads = new Map<ServerUsageRange, Promise<DesktopExternalUsageSummary>>();
const MAX_OPEN_CODE_RECORDS = 50_000;
const MAX_OPEN_CODE_RESETS = 3;

function clearExternalUsageMemory() {
  generation += 1;
  sourceSnapshot = null;
  sourceRead = null;
  sourceBaseSummaries.clear();
  sourceGeneratedAt = null;
  rangeScans.clear();
  rangeReads.clear();
  refreshReads.clear();
  scanScheduler.reset();
}

function withScanLock<T>(task: () => Promise<T>): Promise<T> {
  const result = scanQueue.then(task, task);
  scanQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export function getExternalUsageEnabled(preferences: DesktopPreferencesStore) {
  const value = preferences.get();
  return (
    approved.has(preferences) &&
    value.externalUsageEnabled &&
    value.externalUsageConsentVersion === 2
  );
}

export async function setExternalUsageEnabled(
  preferences: DesktopPreferencesStore,
  enabled: boolean,
  confirm: () => Promise<boolean>,
) {
  if (!enabled) {
    pending.delete(preferences);
    clearExternalUsageMemory();
    preferences.update({ externalUsageEnabled: false });
    return true;
  }
  if (getExternalUsageEnabled(preferences)) return true;
  if (!approved.has(preferences)) {
    let decision = pending.get(preferences);
    if (!decision) {
      decision = Promise.resolve()
        .then(confirm)
        .catch(() => false);
      pending.set(preferences, decision);
    }
    const accepted = await decision;
    if (pending.get(preferences) !== decision) return getExternalUsageEnabled(preferences);
    pending.delete(preferences);
    if (!accepted) return false;
    approved.add(preferences);
  }
  clearExternalUsageMemory();
  preferences.update({ externalUsageEnabled: true, externalUsageConsentVersion: 2 });
  return getExternalUsageEnabled(preferences);
}

async function getSourceSnapshot(requestGeneration: number) {
  if (sourceSnapshot) return sourceSnapshot;
  if (sourceRead) return sourceRead;
  const read = readExternalUsageSources(os.homedir(), () => requestGeneration === generation).then(
    (scan) => {
      if (requestGeneration === generation) sourceSnapshot = scan;
      return scan;
    },
  );
  sourceRead = read;
  try {
    return await read;
  } finally {
    if (sourceRead === read) sourceRead = null;
  }
}

function scanForRange() {
  sourceGeneratedAt ??= new Date(Math.max(Date.now(), lastGeneratedAtMs + 1));
  lastGeneratedAtMs = sourceGeneratedAt.getTime();
  return createRangeScan(sourceGeneratedAt);
}

async function summaryForRange(
  preferences: DesktopPreferencesStore,
  range: ServerUsageRange,
  scan: RangeScan,
  requestGeneration: number,
  continueScan: boolean,
  ownedOpenCodeProfileRoot?: string,
): Promise<DesktopExternalUsageSummary> {
  if (!scan.baseSummary) {
    let cached = sourceBaseSummaries.get(range);
    if (!cached) {
      const source = await getSourceSnapshot(requestGeneration);
      if (requestGeneration !== generation || !getExternalUsageEnabled(preferences)) {
        throw new Error("Provider usage was disabled while reading local sources.");
      }
      for (const candidateRange of ["24h", "7d", "30d", "all"] as const) {
        const built = buildExternalUsageSummary({
          records: source.records,
          providers: source.providers,
          range: candidateRange,
          generatedAt: scan.generatedAt,
          partial: source.partial,
        });
        sourceBaseSummaries.set(candidateRange, {
          summary: built.summary,
          responseCount: built.responseCount,
          providers: source.providers,
          partial: source.partial,
        });
      }
      sourceSnapshot = null;
      cached = sourceBaseSummaries.get(range);
    }
    scan.baseSummary = cached!.summary;
    scan.providers = cached!.providers;
    scan.baseResponseCount = cached!.responseCount;
    scan.partial = cached!.partial;
  }
  if (!scan.done && requestGeneration === generation && continueScan) {
    const roots = resolveOpenCodeUsageRoots(
      os.homedir(),
      process.platform,
      process.env.XDG_DATA_HOME,
      ownedOpenCodeProfileRoot,
    );
    const leaseManagedBatch = scanScheduler.hasLease(preferences, range);
    const batch = await readOpenCodeUsageBatch(
      roots,
      range,
      scan.generatedAt.getTime(),
      scan.checkpoint,
      () =>
        requestGeneration === generation &&
        getExternalUsageEnabled(preferences) &&
        (!leaseManagedBatch || scanScheduler.hasLease(preferences, range)),
    );
    if (requestGeneration !== generation || !getExternalUsageEnabled(preferences)) {
      throw new Error("Provider usage was disabled while reading local sources.");
    }
    if (leaseManagedBatch && !scanScheduler.hasLease(preferences, range)) {
      return summaryForRange(
        preferences,
        range,
        scan,
        requestGeneration,
        false,
        ownedOpenCodeProfileRoot,
      );
    }
    scan.openCodeDetected ||= batch.detected;
    scan.openCodePartial ||= batch.partial;
    if (batch.reset) {
      scan.resetCount += 1;
      scan.openCodeUncombinedCounters = undefined;
      scan.checkpoint = null;
      scan.openCodeSummary = null;
      scan.openCodeResponseCount = 0;
      scan.openCodeRecordIds.clear();
      scan.partial = true;
      scan.openCodePartial = true;
      scan.done = scan.resetCount >= MAX_OPEN_CODE_RESETS;
    } else {
      if (batch.uncombinedCounters) scan.openCodeUncombinedCounters = batch.uncombinedCounters;
      scan.checkpoint = batch.checkpoint;
      scan.done = batch.done;
      scan.partial ||= batch.partial;
      scan.openCodePartial ||= batch.partial;
      const uniqueRecords: (typeof batch.records)[number][] = [];
      for (const record of batch.records) {
        if (scan.openCodeRecordIds.has(record.id)) continue;
        if (scan.openCodeRecordIds.size >= MAX_OPEN_CODE_RECORDS) {
          scan.partial = true;
          scan.openCodePartial = true;
          scan.done = true;
          scan.checkpoint = null;
          break;
        }
        scan.openCodeRecordIds.add(record.id);
        uniqueRecords.push(record);
      }
      if (uniqueRecords.length) {
        const batchResult = buildExternalUsageSummary({
          records: uniqueRecords,
          providers: [],
          range,
          generatedAt: scan.generatedAt,
          partial: scan.partial,
        });
        try {
          scan.openCodeSummary = scan.openCodeSummary
            ? mergeExternalUsageSummaries(scan.openCodeSummary, batchResult.summary)
            : batchResult.summary;
          scan.openCodeResponseCount += batchResult.responseCount;
        } catch {
          // Do not publish overflowed or excessively high-cardinality summaries.
          scan.partial = true;
          scan.openCodePartial = true;
          scan.done = true;
          scan.checkpoint = null;
        }
      }
    }
  }
  const base = scan.baseSummary;
  let usage = base;
  if (scan.openCodeSummary) {
    try {
      usage = mergeExternalUsageSummaries(base, scan.openCodeSummary);
    } catch {
      scan.partial = true;
      scan.openCodePartial = true;
      scan.done = true;
      scan.checkpoint = null;
      scan.openCodeSummary = null;
      scan.openCodeResponseCount = 0;
      scan.openCodeRecordIds.clear();
    }
  }
  const providers = [...scan.providers, buildOpenCodeProviderStatus(scan)];
  return {
    enabled: true,
    scanComplete: scan.done,
    generatedAt: scan.generatedAt.toISOString(),
    responseCount: scan.baseResponseCount + scan.openCodeResponseCount,
    usage,
    providers,
  };
}

export function getExternalUsageSummary(
  preferences: DesktopPreferencesStore,
  range: ServerUsageRange,
  refresh = false,
  continueScan = false,
  ownedOpenCodeProfileRoot?: string | (() => Promise<string | undefined>),
): Promise<DesktopExternalUsageSummary> {
  if (!getExternalUsageEnabled(preferences)) {
    return Promise.reject(new Error("Provider usage is not enabled."));
  }
  const queuedRefresh = refreshReads.get(range);
  if (queuedRefresh) return queuedRefresh;
  const existingRead = rangeReads.get(range);
  if (refresh && existingRead) {
    let queued!: Promise<DesktopExternalUsageSummary>;
    queued = existingRead
      .catch(() => undefined)
      .then(() => {
        if (refreshReads.get(range) === queued) refreshReads.delete(range);
        return getExternalUsageSummary(preferences, range, true, false, ownedOpenCodeProfileRoot);
      })
      .finally(() => {
        if (refreshReads.get(range) === queued) refreshReads.delete(range);
      });
    refreshReads.set(range, queued);
    return queued;
  }
  if (existingRead) return existingRead;
  const profileRootRead =
    typeof ownedOpenCodeProfileRoot === "function"
      ? ownedOpenCodeProfileRoot()
      : Promise.resolve(ownedOpenCodeProfileRoot);
  if (refresh && rangeReads.size === 0) {
    rangeScans.clear();
    sourceBaseSummaries.clear();
    sourceGeneratedAt = null;
    sourceSnapshot = null;
    sourceRead = null;
  }
  let scan = rangeScans.get(range);
  if (!scan) {
    scan = scanForRange();
    rangeScans.set(range, scan);
  }
  const requestGeneration = generation;
  if (scan.done && !refresh) {
    return profileRootRead
      .then((profileRoot) =>
        summaryForRange(preferences, range, scan!, requestGeneration, continueScan, profileRoot),
      )
      .then((result) => {
        if (requestGeneration !== generation || !getExternalUsageEnabled(preferences)) {
          throw new Error("Provider usage was disabled while reading local sources.");
        }
        return result;
      });
  }
  let request!: Promise<DesktopExternalUsageSummary>;
  request = withScanLock(async () => {
    const profileRoot = await profileRootRead;
    const result = await summaryForRange(
      preferences,
      range,
      scan!,
      requestGeneration,
      continueScan,
      profileRoot,
    );
    if (requestGeneration !== generation || !getExternalUsageEnabled(preferences)) {
      throw new Error("Provider usage was disabled while reading local sources.");
    }
    return result;
  }).finally(() => {
    if (rangeReads.get(range) === request) rangeReads.delete(range);
  });
  rangeReads.set(range, request);
  return request;
}

const scanScheduler = new ExternalUsageScanScheduler({
  isEnabled: getExternalUsageEnabled,
  isComplete: (range) => rangeScans.get(range)?.done === true,
  readBatch: (preferences, range, profileRoot) =>
    getExternalUsageSummary(preferences, range, false, true, profileRoot),
  markPartial: async (preferences, range) => {
    const scan = rangeScans.get(range);
    if (!scan?.baseSummary) return null;
    scan.done = true;
    scan.partial = true;
    scan.openCodePartial = true;
    scan.openCodeDetected = true;
    scan.checkpoint = null;
    return summaryForRange(preferences, range, scan, generation, false);
  },
  closeWorker: closeOpenCodeBatchWorker,
});

export function setExternalUsageScanLease(
  preferences: DesktopPreferencesStore,
  leaseId: string,
  range: ServerUsageRange | null,
  profileRoot?: () => Promise<string | undefined>,
) {
  scanScheduler.setLease(preferences, leaseId, range, profileRoot);
}

export function subscribeExternalUsageProgress(
  listener: (range: ServerUsageRange, summary: DesktopExternalUsageSummary) => void,
) {
  return scanScheduler.subscribe(listener);
}

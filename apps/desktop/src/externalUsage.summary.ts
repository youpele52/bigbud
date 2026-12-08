import type { ServerUsageRange, ServerUsageSummaryResult } from "@bigbud/contracts/server/usage.ts";
import type { DesktopExternalUsageProviderSummary } from "@bigbud/contracts/server/externalUsage.ts";
import type { ExternalUsageRecord } from "./externalUsage.parse";

const MAX_BREAKDOWN_ROWS = 2_048;
const MAX_BUCKET_ROWS = 4_096;
const MAX_BUCKET_SHARE_ROWS = 512;

interface UsageAggregate {
  usedTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  turnCount: number;
  responseCount: number;
  unclassifiedTokens: number;
}

const emptyAggregate = (): UsageAggregate => ({
  usedTokens: 0,
  inputTokens: 0,
  cachedInputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 0,
  reasoningOutputTokens: 0,
  turnCount: 0,
  responseCount: 0,
  unclassifiedTokens: 0,
});

function rangeStart(range: ServerUsageRange, now: Date): number | null {
  const duration =
    range === "24h"
      ? 24 * 60 * 60 * 1000
      : range === "7d"
        ? 7 * 24 * 60 * 60 * 1000
        : range === "30d"
          ? 30 * 24 * 60 * 60 * 1000
          : null;
  return duration === null ? null : now.getTime() - duration;
}

function bucketStart(timestamp: string, range: ServerUsageRange): string {
  const date = new Date(timestamp);
  if (range === "all") {
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)).toISOString();
  }
  if (range === "24h") date.setUTCMinutes(0, 0, 0);
  else date.setUTCHours(0, 0, 0, 0);
  return date.toISOString();
}

function addRecord(aggregate: UsageAggregate, record: ExternalUsageRecord): boolean {
  const cachedInputTokens = record.cacheReadTokens + record.cacheWriteTokens;
  const usedTokens =
    record.reportedTokens ?? record.inputTokens + record.outputTokens + cachedInputTokens;
  const next = [
    aggregate.usedTokens + usedTokens,
    aggregate.inputTokens + record.inputTokens,
    aggregate.cachedInputTokens + cachedInputTokens,
    aggregate.cacheReadTokens + record.cacheReadTokens,
    aggregate.cacheWriteTokens + record.cacheWriteTokens,
    aggregate.outputTokens + record.outputTokens,
    aggregate.unclassifiedTokens + (record.unclassifiedTokens ?? 0),
  ];
  if (next.some((value) => !Number.isSafeInteger(value))) return false;
  aggregate.usedTokens = next[0]!;
  aggregate.inputTokens = next[1]!;
  aggregate.cachedInputTokens = next[2]!;
  aggregate.cacheReadTokens = next[3]!;
  aggregate.cacheWriteTokens = next[4]!;
  aggregate.outputTokens = next[5]!;
  aggregate.unclassifiedTokens = next[6]!;
  if (record.granularity !== "aggregate") aggregate.responseCount += 1;
  return true;
}

function addShare(map: Map<string, number>, id: string, tokens: number) {
  map.set(id, (map.get(id) ?? 0) + tokens);
}

function accountingFor(aggregate: UsageAggregate, partial: boolean) {
  return {
    source: "provider-reported" as const,
    partial,
    legacy: false,
    reportedTokens: aggregate.usedTokens,
    estimatedTokens: 0,
    inputTokens: aggregate.inputTokens,
    outputTokens: aggregate.outputTokens,
    cacheReadTokens: aggregate.cacheReadTokens,
    cacheWriteTokens: aggregate.cacheWriteTokens,
    reasoningTokens: 0,
  };
}

function breakdownEntries(map: Map<string, UsageAggregate>, partial: boolean) {
  return [...map.entries()]
    .map(([id, aggregate]) => ({
      accounting: accountingFor(aggregate, partial),
      id,
      label: id === "unknown" ? "Unattributed usage" : id,
      usedTokens: aggregate.usedTokens,
      // External response counts are not bigbud turn counts.
      turnCount: 0,
    }))
    .toSorted(
      (left, right) => right.usedTokens - left.usedTokens || left.label.localeCompare(right.label),
    )
    .slice(0, MAX_BREAKDOWN_ROWS);
}

function shareEntries(map: Map<string, number>) {
  return [...map.entries()]
    .map(([id, usedTokens]) => ({ id, usedTokens }))
    .toSorted((left, right) => left.id.localeCompare(right.id))
    .slice(0, MAX_BUCKET_SHARE_ROWS);
}

export function buildExternalUsageSummary(input: {
  readonly records: ReadonlyArray<ExternalUsageRecord>;
  readonly providers: ReadonlyArray<DesktopExternalUsageProviderSummary>;
  readonly range: ServerUsageRange;
  readonly generatedAt: Date;
  readonly partial: boolean;
}): { readonly summary: ServerUsageSummaryResult; readonly responseCount: number } {
  const start = rangeStart(input.range, input.generatedAt);
  const totals = emptyAggregate();
  const groups = new Map<string, UsageAggregate>();
  const providers = new Map<string, UsageAggregate>();
  const models = new Map<string, UsageAggregate>();
  const bucketProviderShares = new Map<string, Map<string, number>>();
  const bucketModelShares = new Map<string, Map<string, number>>();
  let partial = input.partial;

  for (const record of input.records) {
    const timestamp = record.timestamp === null ? Number.NaN : Date.parse(record.timestamp);
    if (record.granularity === "aggregate") {
      if (
        start !== null ||
        (Number.isFinite(timestamp) && timestamp > input.generatedAt.getTime())
      ) {
        partial = true;
        continue;
      }
    } else if (!Number.isFinite(timestamp) || timestamp > input.generatedAt.getTime()) {
      partial = true;
      continue;
    }
    if (record.granularity !== "aggregate" && start !== null && timestamp < start) continue;
    let bucketTimestamp = timestamp;
    if (record.granularity !== "aggregate" && record.periodStart) {
      const periodStart = Date.parse(record.periodStart);
      if (!Number.isFinite(periodStart) || periodStart >= timestamp) {
        partial = true;
        continue;
      }
      if (start !== null && periodStart < start) {
        if (timestamp > start) partial = true;
        continue;
      }
      const lastIntervalMillisecond = new Date(timestamp - 1).toISOString();
      if (
        bucketStart(record.periodStart, input.range) !==
        bucketStart(lastIntervalMillisecond, input.range)
      ) {
        partial = true;
        continue;
      }
      bucketTimestamp = timestamp - 1;
    }
    const usedTokens =
      record.reportedTokens ??
      record.inputTokens + record.outputTokens + record.cacheReadTokens + record.cacheWriteTokens;
    if (!Number.isSafeInteger(usedTokens)) {
      partial = true;
      continue;
    }
    if (!addRecord(totals, record)) {
      partial = true;
      continue;
    }
    const providerGroup = providers.get(record.provider) ?? emptyAggregate();
    if (!addRecord(providerGroup, record)) {
      partial = true;
      continue;
    }
    providers.set(record.provider, providerGroup);

    const modelId = record.model ?? "unknown";
    const modelGroup = models.get(modelId) ?? emptyAggregate();
    if (!addRecord(modelGroup, record)) {
      partial = true;
      continue;
    }
    models.set(modelId, modelGroup);

    // Undated aggregates contribute to the headline and split, never to the timeline.
    if (record.granularity === "aggregate") continue;
    const startAt = bucketStart(new Date(bucketTimestamp).toISOString(), input.range);
    const bucket = groups.get(startAt) ?? emptyAggregate();
    if (!addRecord(bucket, record)) {
      partial = true;
      continue;
    }
    groups.set(startAt, bucket);
    const providerShares = bucketProviderShares.get(startAt) ?? new Map<string, number>();
    addShare(providerShares, record.provider, usedTokens);
    bucketProviderShares.set(startAt, providerShares);
    const modelShares = bucketModelShares.get(startAt) ?? new Map<string, number>();
    addShare(modelShares, modelId, usedTokens);
    bucketModelShares.set(startAt, modelShares);
  }

  partial ||=
    providers.size > MAX_BREAKDOWN_ROWS ||
    models.size > MAX_BREAKDOWN_ROWS ||
    groups.size > MAX_BUCKET_ROWS ||
    [...bucketProviderShares.values(), ...bucketModelShares.values()].some(
      (shares) => shares.size > MAX_BUCKET_SHARE_ROWS,
    );

  const selectedProviders = input.providers.filter(
    (provider) =>
      provider.status === "partial" ||
      provider.status === "unsupported" ||
      provider.status === "no-data",
  );
  partial ||= selectedProviders.length > 0;
  const providerEntries = breakdownEntries(providers, partial);
  const modelEntries = breakdownEntries(models, partial);
  const buckets = [...groups.entries()]
    .map(([startAt, aggregate]) => ({
      bucketStart: startAt,
      accounting: accountingFor(aggregate, partial),
      usedTokens: aggregate.usedTokens,
      inputTokens: aggregate.inputTokens,
      cachedInputTokens: aggregate.cachedInputTokens,
      outputTokens: aggregate.outputTokens,
      reasoningOutputTokens: 0,
      turnCount: 0,
      providers: shareEntries(bucketProviderShares.get(startAt) ?? new Map()),
      models: shareEntries(bucketModelShares.get(startAt) ?? new Map()),
    }))
    .toSorted((left, right) => left.bucketStart.localeCompare(right.bucketStart))
    .slice(0, MAX_BUCKET_ROWS);

  const finalAccounting = accountingFor(totals, partial);
  const tokenMix = {
    inputTokens: totals.inputTokens,
    cacheReadTokens: totals.cacheReadTokens,
    cacheWriteTokens: totals.cacheWriteTokens,
    outputTokens: totals.outputTokens,
    unclassifiedTokens: totals.unclassifiedTokens,
  };
  const favoriteProvider = providerEntries[0] ?? null;
  const favoriteModel = modelEntries[0] ?? null;

  const summary: ServerUsageSummaryResult = {
    range: input.range,
    generatedAt: input.generatedAt.toISOString(),
    historyStatus: "ready",
    providerCoverage: [],
    totals: {
      accounting: finalAccounting,
      tokenMix,
      usedTokens: totals.usedTokens,
      inputTokens: totals.inputTokens,
      cachedInputTokens: totals.cachedInputTokens,
      outputTokens: totals.outputTokens,
      reasoningOutputTokens: 0,
      turnCount: 0,
    },
    buckets,
    providers: providerEntries,
    models: modelEntries,
    favoriteProvider,
    favoriteModel,
    favoriteMode: null,
    streakDays: 0,
  };
  return { summary, responseCount: totals.responseCount };
}

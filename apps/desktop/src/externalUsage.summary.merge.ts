import type {
  ServerUsageBucket,
  ServerUsageBreakdownEntry,
  ServerUsageSummaryResult,
  ServerUsageTotals,
  UsageSourceMetadata,
} from "@bigbud/contracts/server/usage.ts";

const MAX_BREAKDOWN_ROWS = 2_048;
const MAX_BUCKET_ROWS = 4_096;
const MAX_BUCKET_SHARE_ROWS = 512;

function safeSum(left: number, right: number) {
  const value = left + right;
  if (!Number.isSafeInteger(value))
    throw new RangeError("External usage total exceeded safe integer bounds.");
  return value;
}

function sumNullable(left: number | null, right: number | null) {
  if (left === null || right === null) return null;
  return safeSum(left, right);
}

function mergeAccounting(
  left: UsageSourceMetadata | undefined,
  right: UsageSourceMetadata | undefined,
): UsageSourceMetadata | undefined {
  if (!left) return right;
  if (!right) return left;
  return {
    source: left.source === right.source ? left.source : "mixed",
    partial: left.partial || right.partial,
    legacy: left.legacy || right.legacy,
    reportedTokens: safeSum(left.reportedTokens, right.reportedTokens),
    estimatedTokens: safeSum(left.estimatedTokens, right.estimatedTokens),
    inputTokens: sumNullable(left.inputTokens, right.inputTokens),
    outputTokens: sumNullable(left.outputTokens, right.outputTokens),
    cacheReadTokens: sumNullable(left.cacheReadTokens, right.cacheReadTokens),
    cacheWriteTokens: sumNullable(left.cacheWriteTokens, right.cacheWriteTokens),
    reasoningTokens: sumNullable(left.reasoningTokens, right.reasoningTokens),
  };
}

function mergeEntries(
  left: ReadonlyArray<ServerUsageBreakdownEntry>,
  right: ReadonlyArray<ServerUsageBreakdownEntry>,
) {
  const merged = new Map(left.map((entry) => [entry.id, entry]));
  for (const entry of right) {
    const previous = merged.get(entry.id);
    merged.set(
      entry.id,
      previous
        ? {
            ...entry,
            usedTokens: safeSum(previous.usedTokens, entry.usedTokens),
            turnCount: safeSum(previous.turnCount, entry.turnCount),
            accounting: mergeAccounting(previous.accounting, entry.accounting),
          }
        : entry,
    );
  }
  if (merged.size > MAX_BREAKDOWN_ROWS)
    throw new RangeError("External usage breakdown exceeded its bound.");
  return [...merged.values()].toSorted(
    (a, b) => b.usedTokens - a.usedTokens || a.label.localeCompare(b.label),
  );
}

function mergeShares(left: ServerUsageBucket["providers"], right: ServerUsageBucket["providers"]) {
  const merged = new Map((left ?? []).map((share) => [share.id, share.usedTokens]));
  for (const share of right ?? []) {
    merged.set(share.id, safeSum(merged.get(share.id) ?? 0, share.usedTokens));
  }
  if (merged.size > MAX_BUCKET_SHARE_ROWS)
    throw new RangeError("External usage bucket shares exceeded their bound.");
  return [...merged].map(([id, usedTokens]) => ({ id, usedTokens }));
}

function mergeBucket(left: ServerUsageBucket, right: ServerUsageBucket): ServerUsageBucket {
  return {
    ...right,
    accounting: mergeAccounting(left.accounting, right.accounting),
    providers: mergeShares(left.providers, right.providers),
    models: mergeShares(left.models, right.models),
    usedTokens: safeSum(left.usedTokens, right.usedTokens),
    inputTokens: safeSum(left.inputTokens, right.inputTokens),
    cachedInputTokens: safeSum(left.cachedInputTokens, right.cachedInputTokens),
    outputTokens: safeSum(left.outputTokens, right.outputTokens),
    reasoningOutputTokens: safeSum(left.reasoningOutputTokens, right.reasoningOutputTokens),
    turnCount: safeSum(left.turnCount, right.turnCount),
  };
}

function mergeTotals(left: ServerUsageTotals, right: ServerUsageTotals): ServerUsageTotals {
  const tokenMix =
    left.tokenMix && right.tokenMix
      ? {
          inputTokens: safeSum(left.tokenMix.inputTokens, right.tokenMix.inputTokens),
          cacheReadTokens: safeSum(left.tokenMix.cacheReadTokens, right.tokenMix.cacheReadTokens),
          cacheWriteTokens: safeSum(
            left.tokenMix.cacheWriteTokens,
            right.tokenMix.cacheWriteTokens,
          ),
          outputTokens: safeSum(left.tokenMix.outputTokens, right.tokenMix.outputTokens),
          unclassifiedTokens: safeSum(
            left.tokenMix.unclassifiedTokens,
            right.tokenMix.unclassifiedTokens,
          ),
        }
      : (right.tokenMix ?? left.tokenMix);
  return {
    accounting: mergeAccounting(left.accounting, right.accounting),
    tokenMix,
    usedTokens: safeSum(left.usedTokens, right.usedTokens),
    inputTokens: safeSum(left.inputTokens, right.inputTokens),
    cachedInputTokens: safeSum(left.cachedInputTokens, right.cachedInputTokens),
    outputTokens: safeSum(left.outputTokens, right.outputTokens),
    reasoningOutputTokens: safeSum(left.reasoningOutputTokens, right.reasoningOutputTokens),
    turnCount: safeSum(left.turnCount, right.turnCount),
  };
}

/** Combines one bounded batch summary into compact totals; no source records are retained. */
export function mergeExternalUsageSummaries(
  left: ServerUsageSummaryResult,
  right: ServerUsageSummaryResult,
): ServerUsageSummaryResult {
  const buckets = new Map(left.buckets.map((bucket) => [bucket.bucketStart, bucket]));
  for (const bucket of right.buckets) {
    const previous = buckets.get(bucket.bucketStart);
    buckets.set(bucket.bucketStart, previous ? mergeBucket(previous, bucket) : bucket);
  }
  if (buckets.size > MAX_BUCKET_ROWS)
    throw new RangeError("External usage bucket count exceeded its bound.");
  const providers = mergeEntries(left.providers, right.providers);
  const models = mergeEntries(left.models, right.models);
  return {
    ...right,
    totals: mergeTotals(left.totals, right.totals),
    buckets: [...buckets.values()].toSorted((a, b) => a.bucketStart.localeCompare(b.bucketStart)),
    providers,
    models,
    favoriteProvider: providers[0] ?? null,
    favoriteModel: models[0] ?? null,
    providerCoverage: [...left.providerCoverage, ...right.providerCoverage],
    streakDays: 0,
  };
}

import { ambiguousCounters, usageCounterMetadata } from "./externalUsage.counters.ts";
import { createHash } from "node:crypto";
import { makeExternalUsageRecord, type ExternalUsageRecord } from "./externalUsage.parse.ts";

const MAX_COPILOT_TOKENS = 1_000_000_000_000;

function object(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function tokenCount(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_COPILOT_TOKENS
  );
}

function metricToken(
  details: Record<string, unknown> | null,
  detailName: string,
  usage: Record<string, unknown>,
  usageName: string,
): unknown {
  const detail = object(details?.[detailName]);
  return detail && "tokenCount" in detail ? detail.tokenCount : usage[usageName];
}

/** Reads only persisted session.shutdown counters from Copilot CLI event records. */
export function parseCopilotShutdownLine(
  line: string,
  sessionPath: string,
): ReadonlyArray<ExternalUsageRecord> {
  let decoded: unknown;
  try {
    decoded = JSON.parse(line);
  } catch {
    return [];
  }
  const row = object(decoded);
  const data = object(row?.data);
  if (
    row?.type !== "session.shutdown" ||
    row.ephemeral === true ||
    typeof row.id !== "string" ||
    row.id.length === 0 ||
    !data
  )
    return [];
  const metrics = object(data.modelMetrics);
  if (!metrics) return [];
  const start = typeof data.sessionStartTime === "number" ? data.sessionStartTime : undefined;
  const sessionId = createHash("sha256").update(sessionPath).digest("hex");
  const records: ExternalUsageRecord[] = [];
  for (const [model, rawMetric] of Object.entries(metrics)) {
    const metric = object(rawMetric);
    const usage = object(metric?.usage);
    if (!usage) continue;
    const details = object(metric?.tokenDetails);
    const detailCounts = details
      ? ["input", "output", "cache_read", "cache_write"].map(
          (field) => object(details[field])?.tokenCount,
        )
      : [];
    const disjointDetails = detailCounts.length === 4 && detailCounts.every(tokenCount);
    const counterMetadata = usageCounterMetadata(
      usage,
      undefined,
      disjointDetails
        ? undefined
        : ["reasoning_tokens", "reasoningTokens", "cache_tokens"].concat([
            "cacheReadTokens",
            "cacheWriteTokens",
          ]),
    );
    const input = disjointDetails
      ? detailCounts[0]
      : metricToken(null, "input", usage, "inputTokens");
    const cacheRead = disjointDetails ? detailCounts[2] : 0;
    const cacheWrite = disjointDetails ? detailCounts[3] : 0;
    const output = disjointDetails
      ? detailCounts[1]
      : metricToken(null, "output", usage, "outputTokens");
    const componentsComplete =
      tokenCount(input) && tokenCount(output) && tokenCount(cacheRead) && tokenCount(cacheWrite);
    const classifiedTotal =
      (tokenCount(input) ? input : 0) +
      (tokenCount(output) ? output : 0) +
      (tokenCount(cacheRead) ? cacheRead : 0) +
      (tokenCount(cacheWrite) ? cacheWrite : 0);
    const totalConflict =
      counterMetadata.reportedTokens !== undefined &&
      classifiedTotal > counterMetadata.reportedTokens;
    const detailCounters = details
      ? ["input", "output", "cache_read", "cache_write"].flatMap((field) => {
          const value = object(details[field])?.tokenCount;
          return tokenCount(value) ? [{ field: `tokenDetails.${field}.tokenCount`, value }] : [];
        })
      : [];
    const recordMetadata = totalConflict
      ? {
          ...counterMetadata,
          uncombinedCounters: [...ambiguousCounters(usage), ...detailCounters],
        }
      : { ...counterMetadata, componentsComplete };
    if (
      (!tokenCount(input) && counterMetadata.reportedTokens === undefined) ||
      (!tokenCount(cacheRead) && counterMetadata.reportedTokens === undefined) ||
      (!tokenCount(cacheWrite) && counterMetadata.reportedTokens === undefined) ||
      (!tokenCount(output) && counterMetadata.reportedTokens === undefined) ||
      model.length === 0
    )
      continue;
    const record = makeExternalUsageRecord(
      `copilot:${sessionId}:${row.id}:${model}`,
      row.timestamp,
      model,
      "copilot",
      tokenCount(input) ? input : undefined,
      tokenCount(output) ? output : undefined,
      tokenCount(cacheRead) ? cacheRead : undefined,
      tokenCount(cacheWrite) ? cacheWrite : undefined,
      "aggregate",
      start,
      recordMetadata,
    );
    if (record) records.push(record);
  }
  return records;
}

function checkpointTokenTotal(record: ExternalUsageRecord) {
  return (
    record.inputTokens + record.outputTokens + record.cacheReadTokens + record.cacheWriteTokens
  );
}

/** Converts cumulative Copilot session shutdown checkpoints to non-overlapping token deltas. */
export function copilotCheckpointDelta(
  current: ExternalUsageRecord,
  previous: ExternalUsageRecord | undefined,
): ExternalUsageRecord | null {
  if (!previous) return current;
  const previousTotal =
    previous.reportedTokens ??
    (previous.componentsComplete ? checkpointTokenTotal(previous) : null);
  const currentTotal =
    current.reportedTokens ?? (current.componentsComplete ? checkpointTokenTotal(current) : null);
  if (previousTotal === null || currentTotal === null || currentTotal < previousTotal) return null;

  const totalDelta = currentTotal - previousTotal;
  const categoryReset =
    current.inputTokens < previous.inputTokens ||
    current.outputTokens < previous.outputTokens ||
    current.cacheReadTokens < previous.cacheReadTokens ||
    current.cacheWriteTokens < previous.cacheWriteTokens;
  const categoryValues =
    current.componentsComplete && previous.componentsComplete && !categoryReset
      ? {
          inputTokens: current.inputTokens - previous.inputTokens,
          outputTokens: current.outputTokens - previous.outputTokens,
          cacheReadTokens: current.cacheReadTokens - previous.cacheReadTokens,
          cacheWriteTokens: current.cacheWriteTokens - previous.cacheWriteTokens,
        }
      : { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const classified =
    categoryValues.inputTokens +
    categoryValues.outputTokens +
    categoryValues.cacheReadTokens +
    categoryValues.cacheWriteTokens;
  const canClassify = classified <= totalDelta;
  return {
    ...current,
    inputTokens: canClassify ? categoryValues.inputTokens : 0,
    outputTokens: canClassify ? categoryValues.outputTokens : 0,
    cacheReadTokens: canClassify ? categoryValues.cacheReadTokens : 0,
    cacheWriteTokens: canClassify ? categoryValues.cacheWriteTokens : 0,
    ...(current.reportedTokens !== undefined ||
    previous.reportedTokens !== undefined ||
    classified !== totalDelta
      ? {
          reportedTokens: totalDelta,
          unclassifiedTokens: totalDelta - (canClassify ? classified : 0),
        }
      : {}),
  };
}

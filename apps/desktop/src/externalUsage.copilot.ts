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
    const input = metricToken(details, "input", usage, "inputTokens");
    const cacheRead = metricToken(details, "cache_read", usage, "cacheReadTokens");
    const cacheWrite = metricToken(details, "cache_write", usage, "cacheWriteTokens");
    const output = metricToken(details, "output", usage, "outputTokens");
    if (
      !tokenCount(input) ||
      !tokenCount(cacheRead) ||
      !tokenCount(cacheWrite) ||
      !tokenCount(output) ||
      model.length === 0
    )
      continue;
    const record = makeExternalUsageRecord(
      `copilot:${sessionId}:${row.id}:${model}`,
      row.timestamp,
      model,
      "copilot",
      input,
      output,
      cacheRead,
      cacheWrite,
      "aggregate",
      start,
    );
    if (record) records.push(record);
  }
  return records;
}

/** Converts cumulative Copilot session shutdown checkpoints to non-overlapping token deltas. */
export function copilotCheckpointDelta(
  current: ExternalUsageRecord,
  previous: ExternalUsageRecord | undefined,
): ExternalUsageRecord {
  if (!previous) return current;
  const currentTotal =
    current.inputTokens + current.outputTokens + current.cacheReadTokens + current.cacheWriteTokens;
  const previousTotal =
    previous.inputTokens +
    previous.outputTokens +
    previous.cacheReadTokens +
    previous.cacheWriteTokens;
  if (currentTotal < previousTotal) return current;
  return {
    ...current,
    inputTokens: Math.max(0, current.inputTokens - previous.inputTokens),
    outputTokens: Math.max(0, current.outputTokens - previous.outputTokens),
    cacheReadTokens: Math.max(0, current.cacheReadTokens - previous.cacheReadTokens),
    cacheWriteTokens: Math.max(0, current.cacheWriteTokens - previous.cacheWriteTokens),
  };
}

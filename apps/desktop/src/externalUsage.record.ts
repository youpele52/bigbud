export interface ExternalUsageRecord {
  readonly id: string;
  readonly timestamp: string | null;
  readonly provider:
    | "claude"
    | "codex"
    | "copilot"
    | "cursor"
    | "muse"
    | "opencode"
    | "ohMyPi"
    | "pi";
  readonly model: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly granularity?: "response" | "aggregate";
  readonly periodStart?: string;
  readonly reportedTokens?: number;
  readonly unclassifiedTokens?: number;
  readonly componentsComplete?: boolean;
  readonly uncombinedCounters?: ReadonlyArray<{ readonly field: string; readonly value: number }>;
}

function validTokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function normalizeTimestamp(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && Math.abs(value) <= 8.64e15) {
    return new Date(value).toISOString();
  }
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) {
    return new Date(value).toISOString();
  }
  return null;
}

export function makeExternalUsageRecord(
  id: unknown,
  timestamp: unknown,
  model: unknown,
  provider: ExternalUsageRecord["provider"],
  input: unknown,
  output: unknown,
  cacheRead: unknown,
  cacheWrite: unknown,
  granularity?: ExternalUsageRecord["granularity"],
  periodStart?: unknown,
  totals?: {
    readonly reportedTokens?: unknown;
    readonly uncombinedCounters?: ExternalUsageRecord["uncombinedCounters"];
    readonly forceUnclassified?: boolean;
    readonly componentsComplete?: boolean;
  },
): ExternalUsageRecord | null {
  if (typeof id !== "string" || id.length === 0 || id.length > 256) return null;
  const normalizedTimestamp = normalizeTimestamp(timestamp);
  const normalizedPeriodStart =
    periodStart === undefined ? undefined : normalizeTimestamp(periodStart);
  if (
    (!normalizedTimestamp && granularity !== "aggregate") ||
    (periodStart !== undefined && !normalizedPeriodStart)
  )
    return null;
  const reportedTokens =
    totals?.reportedTokens === undefined ? undefined : validTokenCount(totals.reportedTokens);
  if (reportedTokens === null) return null;
  const component = (value: unknown, fallback: number | null) => {
    const parsed = validTokenCount(value);
    return parsed ?? fallback;
  };
  const inputTokens = component(input, reportedTokens !== undefined ? 0 : null);
  const outputTokens = component(output, reportedTokens !== undefined ? 0 : null);
  const cacheReadTokens = component(cacheRead ?? 0, reportedTokens !== undefined ? 0 : null);
  const cacheWriteTokens = component(cacheWrite ?? 0, reportedTokens !== undefined ? 0 : null);
  if (
    inputTokens === null ||
    outputTokens === null ||
    cacheReadTokens === null ||
    cacheWriteTokens === null
  ) {
    return null;
  }
  const classifiedTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  const componentsOverlapTotal =
    reportedTokens !== undefined &&
    (classifiedTokens > reportedTokens || totals?.forceUnclassified === true);
  return {
    id,
    timestamp: normalizedTimestamp,
    provider,
    model: typeof model === "string" && model.trim().length > 0 ? model.trim().slice(0, 256) : null,
    inputTokens,
    outputTokens,
    cacheReadTokens: componentsOverlapTotal ? 0 : cacheReadTokens,
    cacheWriteTokens: componentsOverlapTotal ? 0 : cacheWriteTokens,
    ...(componentsOverlapTotal ? { inputTokens: 0, outputTokens: 0 } : {}),
    ...(reportedTokens !== undefined
      ? {
          reportedTokens,
          unclassifiedTokens: Math.max(
            0,
            reportedTokens - (componentsOverlapTotal ? 0 : classifiedTokens),
          ),
        }
      : {}),
    ...(totals?.uncombinedCounters ? { uncombinedCounters: totals.uncombinedCounters } : {}),
    ...(totals?.componentsComplete !== undefined
      ? { componentsComplete: totals.componentsComplete }
      : {}),
    ...(granularity ? { granularity } : {}),
    ...(normalizedPeriodStart ? { periodStart: normalizedPeriodStart } : {}),
  };
}

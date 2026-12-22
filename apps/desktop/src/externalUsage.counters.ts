const TOTAL_FIELDS = [
  "total_tokens",
  "totalTokens",
  "total_token_count",
  "totalTokenCount",
] as const;
const UNCOMBINED_FIELDS = ["reasoning_tokens", "reasoningTokens", "cache_tokens"] as const;
const MAX_RAW_COUNTERS = 64;
const RAW_FIELDS = [
  "input_tokens",
  "output_tokens",
  "cache_read_input_tokens",
  "cache_creation_input_tokens",
  "cache_write_input_tokens",
  "cached_input_tokens",
  "cache_read_tokens",
  "cache_write_tokens",
  "inputTokens",
  "outputTokens",
  "cacheReadTokens",
  "cacheWriteTokens",
  "input",
  "output",
  "cacheRead",
  "cacheWrite",
  "reasoning_tokens",
  "reasoningTokens",
  "cache_tokens",
  "cached_tokens",
] as const;

function object(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function validTokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function rawCounters(usage: Record<string, unknown>, fields: ReadonlyArray<string>) {
  return fields.flatMap((field) => {
    const value = validTokenCount(usage[field]);
    return value === null ? [] : [{ field, value }];
  });
}

/** Extracts only explicitly allowlisted numeric usage fields, never provider payloads. */
export function usageCounterMetadata(
  usage: Record<string, unknown>,
  totalFields: ReadonlyArray<string> = TOTAL_FIELDS,
  uncombinedFields: ReadonlyArray<string> = UNCOMBINED_FIELDS,
) {
  const presentTotals = totalFields
    .filter((field) => field in usage)
    .flatMap((field) => {
      const value = validTokenCount(usage[field]);
      return value === null ? [] : [{ field, value }];
    });
  const totalValues = new Set(presentTotals.map(({ value }) => value));
  const reportedTokens =
    presentTotals.length > 0 && totalValues.size === 1 ? presentTotals[0]!.value : undefined;
  const conflictingTotals = presentTotals.length > 1 && totalValues.size > 1 ? presentTotals : [];
  const uncombinedCounters = [...rawCounters(usage, uncombinedFields), ...conflictingTotals];
  return {
    ...(reportedTokens !== undefined ? { reportedTokens } : {}),
    ...(uncombinedCounters.length > 0 ? { uncombinedCounters } : {}),
  };
}

/** Extracts allowlisted counters from expected usage events when no chartable record exists. */
export function uncombinedCountersFromRow(provider: string, value: unknown) {
  const row = object(value);
  const usages: Record<string, unknown>[] = [];
  const add = (value: unknown) => {
    const usage = object(value);
    if (usage) usages.push(usage);
  };
  if (
    provider === "claude" &&
    row?.type === "assistant" &&
    object(row.message)?.role === "assistant"
  )
    add(object(row.message)?.usage);
  if (
    (provider === "pi" || provider === "ohMyPi") &&
    row?.type === "message" &&
    object(row.message)?.role === "assistant"
  )
    add(object(row.message)?.usage);
  if (provider === "codex" && row?.type === "token_usage_record") add(object(row.payload)?.usage);
  if (provider === "muse" && row?.record_type === "event" && row.payload_type === "runtime.session")
    add(object(object(row.payload)?.event)?.usage);
  if (provider === "cursor" && (object(row?.message)?.role ?? row?.role) === "assistant")
    add(object(row?.message)?.usage);
  if (provider === "copilot" && row?.type === "session.shutdown" && row.ephemeral !== true) {
    const metrics = object(object(row.data)?.modelMetrics);
    for (const metric of Object.values(metrics ?? {})) add(object(metric)?.usage);
  }
  return usages.flatMap((usage) => rawCounters(usage, RAW_FIELDS)).slice(0, MAX_RAW_COUNTERS);
}

export function ambiguousCounters(usage: Record<string, unknown>) {
  return rawCounters(usage, RAW_FIELDS);
}

/** Keeps ambiguous values from an OpenCode `tokens` object under their source field names. */
export function uncombinedCountersFromUsage(usage: Record<string, unknown>) {
  const counters = rawCounters(usage, ["input", "output", "reasoning"]);
  const cache = object(usage.cache);
  for (const field of ["read", "write"] as const) {
    const value = validTokenCount(cache?.[field]);
    if (value !== null) counters.push({ field: `cache.${field}`, value });
  }
  return counters;
}

/** Retains source fields only when classified components conflict with an authoritative total. */
export function usageCounterMetadataForComponents(
  usage: Record<string, unknown>,
  components: ReadonlyArray<unknown>,
  totalFields: ReadonlyArray<string> = TOTAL_FIELDS,
  uncombinedFields: ReadonlyArray<string> = UNCOMBINED_FIELDS,
  conflictCounters?: ReadonlyArray<{ readonly field: string; readonly value: number }>,
) {
  const metadata = usageCounterMetadata(usage, totalFields, uncombinedFields);
  if (metadata.reportedTokens === undefined) return metadata;
  const classified = components.reduce<number>(
    (sum, component) => sum + (validTokenCount(component) ?? 0),
    0,
  );
  return classified > metadata.reportedTokens
    ? { ...metadata, uncombinedCounters: conflictCounters ?? ambiguousCounters(usage) }
    : metadata;
}

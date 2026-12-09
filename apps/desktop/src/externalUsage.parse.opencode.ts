import {
  uncombinedCountersFromUsage,
  usageCounterMetadataForComponents,
} from "./externalUsage.counters.ts";
import { makeExternalUsageRecord, type ExternalUsageRecord } from "./externalUsage.record.ts";

function object(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** OpenCode's assistant message metadata, returned by a read-only SQLite projection. */
export function parseOpenCodeUsageRecord(
  value: unknown,
  fallback: { id: string; created?: number },
): ExternalUsageRecord | null {
  const row = object(value);
  if (!row || (row.role !== undefined && row.role !== "assistant")) return null;
  const tokenData = object(row.tokens);
  const cache = object(tokenData?.cache);
  const modelData = object(row.model);
  const model = modelData?.id ?? modelData?.modelID ?? row.modelID;
  const timestamp = object(row.time)?.created ?? fallback.created;
  return makeExternalUsageRecord(
    typeof row.id === "string" ? row.id : fallback.id,
    timestamp,
    model,
    "opencode",
    tokenData?.input,
    typeof tokenData?.output === "number" && typeof tokenData.reasoning === "number"
      ? tokenData.output + tokenData.reasoning
      : tokenData?.output,
    cache?.read ?? 0,
    cache?.write ?? 0,
    undefined,
    undefined,
    tokenData
      ? usageCounterMetadataForComponents(
          tokenData,
          [
            tokenData.input,
            typeof tokenData.output === "number" && typeof tokenData.reasoning === "number"
              ? tokenData.output + tokenData.reasoning
              : tokenData.output,
            cache?.read ?? 0,
            cache?.write ?? 0,
          ],
          ["total", "total_tokens", "totalTokens"],
          undefined,
          uncombinedCountersFromUsage(tokenData),
        )
      : undefined,
  );
}

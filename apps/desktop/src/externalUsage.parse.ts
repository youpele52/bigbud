import {
  ambiguousCounters,
  usageCounterMetadata,
  usageCounterMetadataForComponents,
} from "./externalUsage.counters.ts";

import { makeExternalUsageRecord, type ExternalUsageRecord } from "./externalUsage.record.ts";
export { makeExternalUsageRecord } from "./externalUsage.record.ts";
export type { ExternalUsageRecord } from "./externalUsage.record.ts";

export interface ParsedExternalUsage {
  readonly records: ReadonlyArray<ExternalUsageRecord>;
  readonly malformedRecords: number;
  readonly processedRecords: number;
  readonly compactionRecords: number;
  readonly meteredCompactionRecords: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validTokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function parsePiAssistant(
  provider: "pi" | "ohMyPi",
  value: Record<string, unknown>,
): ExternalUsageRecord | null {
  if (value.type !== "message" || !isRecord(value.message)) return null;
  const message = value.message;
  if (message.role !== "assistant" || !isRecord(message.usage)) return null;
  const usage = message.usage;
  return makeExternalUsageRecord(
    message.id ?? value.id,
    value.timestamp ?? message.timestamp,
    message.responseModel ?? message.model ?? value.model,
    provider,
    usage.input,
    usage.output,
    usage.cacheRead ?? 0,
    usage.cacheWrite ?? 0,
    undefined,
    undefined,
    usageCounterMetadataForComponents(
      usage,
      [usage.input, usage.output, usage.cacheRead ?? 0, usage.cacheWrite ?? 0],
      undefined,
      ["reasoning_tokens", "reasoningTokens", "cache_tokens", "cached_tokens"],
    ),
  );
}

function parsePiAggregate(
  provider: "pi" | "ohMyPi",
  value: Record<string, unknown>,
  kind: "usage" | "compaction",
): ExternalUsageRecord | null {
  if (!isRecord(value.usage)) return null;
  const usage = value.usage;
  if (typeof value.id !== "string" || value.id.length === 0) return null;
  return makeExternalUsageRecord(
    `${kind}:${value.id}`,
    value.timestamp,
    value.model,
    provider,
    usage.input,
    usage.output,
    usage.cacheRead ?? 0,
    usage.cacheWrite ?? 0,
    "aggregate",
    undefined,
    usageCounterMetadataForComponents(
      usage,
      [usage.input, usage.output, usage.cacheRead ?? 0, usage.cacheWrite ?? 0],
      undefined,
      ["reasoning_tokens", "reasoningTokens", "cache_tokens", "cached_tokens"],
    ),
  );
}

/** Parses only response metadata; content, tools, prompts, and all unknown fields are discarded. */
export function parseProviderUsageJsonl(
  text: string,
  recordLimit: number,
  provider: "pi" | "ohMyPi" = "pi",
): ParsedExternalUsage {
  const records = new Map<string, ExternalUsageRecord>();
  let malformedRecords = 0;
  let processed = 0;
  let compactionRecords = 0;
  let meteredCompactionRecords = 0;
  for (const line of text.split("\n")) {
    if (line.length === 0) continue;
    if (processed >= recordLimit) {
      malformedRecords += 1;
      break;
    }
    processed += 1;
    let decoded: unknown;
    try {
      decoded = JSON.parse(line);
    } catch {
      malformedRecords += 1;
      continue;
    }
    if (!isRecord(decoded)) {
      malformedRecords += 1;
      continue;
    }
    if (decoded.type === "compaction") {
      compactionRecords += 1;
      const record = parsePiAggregate(provider, decoded, "compaction");
      if (record) {
        records.set(record.id, record);
        meteredCompactionRecords += 1;
      }
      continue;
    }
    if (decoded.type === "usage") {
      const record = parsePiAggregate(provider, decoded, "usage");
      if (record) records.set(record.id, record);
      else malformedRecords += 1;
      continue;
    }
    if (
      decoded.type !== "message" ||
      !isRecord(decoded.message) ||
      decoded.message.role !== "assistant"
    )
      continue;
    const parsed = parsePiAssistant(provider, decoded);
    if (parsed) records.set(parsed.id, parsed);
    else malformedRecords += 1;
  }
  return {
    records: [...records.values()],
    malformedRecords,
    processedRecords: processed,
    compactionRecords,
    meteredCompactionRecords,
  };
}

function object(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Claude response usage fields only; message body and every non-usage field are discarded. */
export function parseClaudeUsageLine(line: string): ExternalUsageRecord | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  const row = object(value);
  const message = object(row?.message);
  const usage = object(message?.usage);
  if (row?.type !== "assistant" || !message || !usage || message.model === "<synthetic>")
    return null;
  const id = typeof message.id === "string" ? message.id : row.requestId;
  return makeExternalUsageRecord(
    typeof id === "string" && typeof row.requestId === "string" ? `${id}:${row.requestId}` : id,
    row.timestamp,
    message.model,
    "claude",
    usage.input_tokens,
    usage.output_tokens,
    usage.cache_read_input_tokens ?? 0,
    usage.cache_creation_input_tokens ?? 0,
    undefined,
    undefined,
    usageCounterMetadataForComponents(usage, [
      usage.input_tokens,
      usage.output_tokens,
      usage.cache_read_input_tokens ?? 0,
      usage.cache_creation_input_tokens ?? 0,
    ]),
  );
}

/** Includes separately metered Claude advisor responses from the same assistant record. */
export function parseClaudeUsageRecordsLine(line: string): ReadonlyArray<ExternalUsageRecord> {
  const primary = parseClaudeUsageLine(line);
  if (!primary) return [];
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return [primary];
  }
  const usage = object(object(value)?.message)?.usage;
  const iterations = object(usage)?.iterations;
  if (!Array.isArray(iterations)) return [primary];
  const records = [primary];
  for (const [index, value] of iterations.entries()) {
    const advisor = object(value);
    if (advisor?.type !== "advisor_message" || advisor.model === "<synthetic>") continue;
    const id = `${primary.id}:advisor:${index}`;
    const record = makeExternalUsageRecord(
      id,
      primary.timestamp,
      advisor.model,
      "claude",
      advisor.input_tokens,
      advisor.output_tokens,
      advisor.cache_read_input_tokens ?? 0,
      advisor.cache_creation_input_tokens ?? 0,
      undefined,
      undefined,
      usageCounterMetadataForComponents(advisor, [
        advisor.input_tokens,
        advisor.output_tokens,
        advisor.cache_read_input_tokens ?? 0,
        advisor.cache_creation_input_tokens ?? 0,
      ]),
    );
    if (record) records.push(record);
  }
  return records;
}

/** Muse runtime completion counters use cache/reasoning as subsets of input/output. */
export function parseMuseUsageLine(line: string): ExternalUsageRecord | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  const row = object(value);
  const payload = object(row?.payload);
  const event = object(payload?.event);
  const usage = object(event?.usage);
  const stream = object(row?.stream);
  if (
    row?.schema_version !== 1 ||
    row.record_type !== "event" ||
    row.payload_type !== "runtime.session" ||
    (row.payload_schema_version !== 1 && row.payload_schema_version !== 3) ||
    stream?.kind !== "session" ||
    typeof stream.id !== "string" ||
    !["model_completed", "automated_review_completed"].includes(String(event?.kind)) ||
    !usage
  )
    return null;
  const counterMetadata = usageCounterMetadata(usage);
  const input =
    validTokenCount(usage.input_tokens) ??
    (counterMetadata.reportedTokens !== undefined ? 0 : null);
  const cacheRead =
    validTokenCount(
      usage.cache_read_tokens ?? usage.cached_input_tokens ?? usage.cached_tokens ?? 0,
    ) ?? (counterMetadata.reportedTokens !== undefined ? 0 : null);
  const cacheWrite =
    validTokenCount(usage.cache_write_tokens ?? 0) ??
    (counterMetadata.reportedTokens !== undefined ? 0 : null);
  const cacheConflicts =
    input !== null && cacheRead !== null && cacheWrite !== null && cacheRead + cacheWrite > input;
  if (
    input === null ||
    cacheRead === null ||
    cacheWrite === null ||
    (cacheConflicts && counterMetadata.reportedTokens === undefined)
  )
    return null;
  const model = typeof event?.model === "string" ? event.model : object(event?.model)?.model_id;
  const sourceId =
    typeof payload?.source_run_record_id === "string" ? payload.source_run_record_id : row.id;
  return makeExternalUsageRecord(
    sourceId,
    typeof row.recorded_at === "number" ? Math.trunc(row.recorded_at / 1_000) : null,
    model,
    "muse",
    usage.input_tokens === undefined ? undefined : input - cacheRead - cacheWrite,
    usage.output_tokens,
    cacheRead,
    cacheWrite,
    undefined,
    undefined,
    cacheConflicts
      ? {
          ...counterMetadata,
          forceUnclassified: true,
          uncombinedCounters: ambiguousCounters(usage),
        }
      : usageCounterMetadataForComponents(usage, [
          input - cacheRead - cacheWrite,
          usage.output_tokens,
          cacheRead,
          cacheWrite,
        ]),
  );
}

/** Codex request ledger events are accepted only with stable response IDs; snapshots are not summed. */
export function parseCodexUsageLine(
  line: string,
  model: string | null,
): ExternalUsageRecord | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  const row = object(value);
  const payload = object(row?.payload);
  const usage = object(payload?.usage);
  if (row?.type !== "token_usage_record" || !payload || !usage) return null;
  const counterMetadata = usageCounterMetadata(usage);
  const safeModel =
    typeof model === "string" && model.trim().length > 0 && !model.trim().startsWith("<")
      ? model
      : null;
  if (!safeModel && counterMetadata.reportedTokens === undefined) return null;
  const responseId = payload.response_id;
  if (typeof responseId !== "string" || responseId.length === 0) return null;
  const input =
    validTokenCount(usage.input_tokens) ??
    (counterMetadata.reportedTokens !== undefined ? 0 : null);
  const cached =
    validTokenCount(usage.cached_input_tokens ?? 0) ??
    (counterMetadata.reportedTokens !== undefined ? 0 : null);
  const cacheWrite =
    validTokenCount(usage.cache_write_input_tokens ?? 0) ??
    (counterMetadata.reportedTokens !== undefined ? 0 : null);
  const cacheConflicts =
    input !== null && cached !== null && cacheWrite !== null && cached + cacheWrite > input;
  if (
    input === null ||
    cached === null ||
    cacheWrite === null ||
    (cacheConflicts && counterMetadata.reportedTokens === undefined)
  )
    return null;
  return makeExternalUsageRecord(
    responseId,
    row.timestamp,
    safeModel,
    "codex",
    usage.input_tokens === undefined ? undefined : input - cached - cacheWrite,
    usage.output_tokens,
    cached,
    cacheWrite,
    undefined,
    undefined,
    cacheConflicts
      ? {
          ...counterMetadata,
          forceUnclassified: true,
          uncombinedCounters: ambiguousCounters(usage),
        }
      : usageCounterMetadataForComponents(usage, [
          input - cached - cacheWrite,
          usage.output_tokens,
          cached,
          cacheWrite,
        ]),
  );
}

export { parseOpenCodeUsageRecord } from "./externalUsage.parse.opencode.ts";

import { createHash } from "node:crypto";
import { makeExternalUsageRecord, type ExternalUsageRecord } from "./externalUsage.parse.ts";

const MAX_CURSOR_TOKENS = 1_000_000_000_000;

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
    value <= MAX_CURSOR_TOKENS
  );
}

function cursorTimestamp(value: unknown): unknown {
  if (typeof value !== "number") return value;
  if (!Number.isSafeInteger(value) || value < 0) return null;
  // Cursor transcript envelopes use Unix seconds; accept millisecond values defensively too.
  return value < 1_000_000_000_000 ? value * 1_000 : value;
}

/** Reads only explicit assistant usage counters from Cursor's local agent transcript events. */
export function parseCursorUsageLine(
  line: string,
  sessionPath: string,
): ExternalUsageRecord | null {
  let decoded: unknown;
  try {
    decoded = JSON.parse(line);
  } catch {
    return null;
  }
  const row = object(decoded);
  const message = object(row?.message);
  const usage = object(message?.usage);
  const role = message?.role ?? row?.role;
  if (!row || !message || !usage || role !== "assistant") return null;

  const responseId = usage.message_id ?? message.id;
  const input = usage.input_tokens;
  const output = usage.output_tokens;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  if (
    typeof responseId !== "string" ||
    responseId.length === 0 ||
    !tokenCount(input) ||
    !tokenCount(output) ||
    !tokenCount(cacheRead) ||
    !tokenCount(cacheWrite)
  )
    return null;

  const modelInfo = object(message.modelInfo);
  const model = message.model ?? modelInfo?.modelId;
  if (typeof model !== "string" || model.length === 0 || model.startsWith("<")) return null;
  const sessionId = createHash("sha256").update(sessionPath).digest("hex");
  return makeExternalUsageRecord(
    `cursor:${sessionId}:${responseId}`,
    cursorTimestamp(row.timestamp),
    model,
    "cursor",
    input,
    output,
    cacheRead,
    cacheWrite,
  );
}

import { describe, expect, it } from "vitest";
import { parseCopilotShutdownLine } from "./externalUsage.copilot.ts";
import {
  parseCodexUsageLine,
  parseMuseUsageLine,
  parseProviderUsageJsonl,
} from "./externalUsage.parse.ts";
import { uncombinedCountersFromUsage } from "./externalUsage.counters.ts";

describe("authoritative provider token totals", () => {
  it("accepts an undated aggregate total without inventing a timestamp", () => {
    const parsed = parseCopilotShutdownLine(
      JSON.stringify({
        type: "session.shutdown",
        id: "undated-total",
        data: {
          modelMetrics: {
            model: { usage: { totalTokens: 25 } },
          },
        },
      }),
      "undated-session",
    )[0];
    expect(parsed).toMatchObject({
      granularity: "aggregate",
      reportedTokens: 25,
      inputTokens: 0,
      outputTokens: 0,
      unclassifiedTokens: 25,
    });
    expect(parsed?.timestamp).toBeNull();
  });

  it("uses valid source totals with no breakdown and keeps ambiguous counters separate", () => {
    const parsed = parseProviderUsageJsonl(
      JSON.stringify({
        type: "message",
        id: "pi-total-only",
        timestamp: "2026-12-01T10:00:00Z",
        message: {
          role: "assistant",
          model: "pi-test",
          usage: { total_tokens: 0, reasoning_tokens: 7, cached_tokens: 3 },
        },
      }),
      10,
    ).records[0];
    expect(parsed).toMatchObject({
      reportedTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      unclassifiedTokens: 0,
      uncombinedCounters: [
        { field: "reasoning_tokens", value: 7 },
        { field: "cached_tokens", value: 3 },
      ],
    });
    expect(
      parseProviderUsageJsonl(
        JSON.stringify({
          type: "message",
          id: "invalid-total",
          timestamp: "2026-12-01T10:00:00Z",
          message: { role: "assistant", usage: { total_tokens: Number.MAX_SAFE_INTEGER + 1 } },
        }),
        10,
      ).records,
    ).toEqual([]);
  });

  it("does not choose between conflicting native total fields", () => {
    const parsed = parseProviderUsageJsonl(
      JSON.stringify({
        type: "message",
        id: "conflicting-totals",
        timestamp: "2026-12-01T10:00:00Z",
        message: {
          role: "assistant",
          usage: {
            total_tokens: 10,
            totalTokens: 11,
            input: 7,
            output: 2,
          },
        },
      }),
      10,
    ).records[0];
    expect(parsed).not.toHaveProperty("reportedTokens");
    expect(parsed).toMatchObject({
      inputTokens: 7,
      outputTokens: 2,
      uncombinedCounters: [
        { field: "total_tokens", value: 10 },
        { field: "totalTokens", value: 11 },
      ],
    });
  });

  it("does not add Copilot's generic cache subset twice", () => {
    const parsed = parseCopilotShutdownLine(
      JSON.stringify({
        type: "session.shutdown",
        id: "generic-cache",
        timestamp: "2026-12-01T10:00:00Z",
        data: {
          modelMetrics: {
            model: {
              usage: { totalTokens: 20, inputTokens: 10, outputTokens: 2, cacheReadTokens: 8 },
            },
          },
        },
      }),
      "generic-cache-session",
    )[0];
    expect(parsed).toMatchObject({
      reportedTokens: 20,
      inputTokens: 10,
      outputTokens: 2,
      cacheReadTokens: 0,
      unclassifiedTokens: 8,
      uncombinedCounters: [{ field: "cacheReadTokens", value: 8 }],
    });
  });

  it("keeps valid Codex and Muse totals unsplit when cache fields conflict", () => {
    const codex = parseCodexUsageLine(
      JSON.stringify({
        type: "token_usage_record",
        timestamp: "2026-12-01T10:00:00Z",
        payload: {
          response_id: "codex-conflict",
          usage: { total_tokens: 12, input_tokens: 1, cached_input_tokens: 5, output_tokens: 2 },
        },
      }),
      null,
    );
    const muse = parseMuseUsageLine(
      JSON.stringify({
        schema_version: 1,
        record_type: "event",
        payload_type: "runtime.session",
        payload_schema_version: 1,
        id: "muse-conflict",
        recorded_at: 1_798_500_000_000_000,
        stream: { kind: "session", id: "session-1" },
        payload: {
          event: {
            kind: "model_completed",
            usage: { total_tokens: 12, input_tokens: 1, cache_read_tokens: 5, output_tokens: 2 },
          },
        },
      }),
    );
    expect(codex).toMatchObject({
      reportedTokens: 12,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      unclassifiedTokens: 12,
    });
    expect(muse).toMatchObject({
      reportedTokens: 12,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      unclassifiedTokens: 12,
    });
  });

  it("keeps valid totals when Codex and Muse components are invalid", () => {
    const codex = parseCodexUsageLine(
      JSON.stringify({
        type: "token_usage_record",
        timestamp: "2026-12-01T10:00:00Z",
        payload: {
          response_id: "codex-invalid-input",
          usage: { total_tokens: 12, input_tokens: -1, output_tokens: 2 },
        },
      }),
      "codex-model",
    );
    const muse = parseMuseUsageLine(
      JSON.stringify({
        schema_version: 1,
        record_type: "event",
        payload_type: "runtime.session",
        payload_schema_version: 1,
        id: "muse-invalid-input",
        recorded_at: 1_798_500_000_000_000,
        stream: { kind: "session", id: "session-1" },
        payload: {
          event: {
            kind: "model_completed",
            usage: { total_tokens: 12, input_tokens: -1, output_tokens: 2 },
          },
        },
      }),
    );
    expect(codex).toMatchObject({
      reportedTokens: 12,
      inputTokens: 0,
      outputTokens: 2,
      unclassifiedTokens: 10,
    });
    expect(muse).toMatchObject({
      reportedTokens: 12,
      inputTokens: 0,
      outputTokens: 2,
      unclassifiedTokens: 10,
    });
  });

  it("exports bounded OpenCode raw counter extraction with nested source names", () => {
    expect(
      uncombinedCountersFromUsage({
        input: 20,
        output: 4,
        reasoning: 3,
        total: 27,
        cache: { read: 8, write: 2 },
        prompt: "not retained",
      }),
    ).toEqual([
      { field: "input", value: 20 },
      { field: "output", value: 4 },
      { field: "reasoning", value: 3 },
      { field: "cache.read", value: 8 },
      { field: "cache.write", value: 2 },
    ]);
  });

  it("keeps valid totals authoritative when component counters conflict or overflow", () => {
    const parsed = parseProviderUsageJsonl(
      JSON.stringify({
        type: "message",
        id: "pi-conflict",
        timestamp: "2026-12-01T10:00:00Z",
        message: {
          role: "assistant",
          usage: {
            totalTokens: 3,
            input: Number.MAX_SAFE_INTEGER,
            output: 1,
            cacheRead: 4,
          },
        },
      }),
      10,
    ).records[0];
    expect(parsed).toMatchObject({
      reportedTokens: 3,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      unclassifiedTokens: 3,
    });
  });
});

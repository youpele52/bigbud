import { describe, expect, it } from "vitest";
import { copilotCheckpointDelta, parseCopilotShutdownLine } from "./externalUsage.copilot.ts";
import { parseCursorUsageLine } from "./externalUsage.cursor.ts";
import {
  parseClaudeUsageLine,
  parseCodexUsageLine,
  parseMuseUsageLine,
  parseOpenCodeUsageRecord,
  parseProviderUsageJsonl,
} from "./externalUsage.parse.ts";

describe("independent local provider usage parsers", () => {
  it("reads only Claude assistant usage and normalizes cache counters", () => {
    const parsed = parseClaudeUsageLine(
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-12-01T10:00:00Z",
        requestId: "request-1",
        message: {
          id: "message-1",
          model: "claude-test",
          usage: {
            input_tokens: 10,
            output_tokens: 4,
            cache_read_input_tokens: 3,
            cache_creation_input_tokens: 2,
          },
          content: [{ text: "private prompt" }],
        },
      }),
    );
    expect(parsed).toMatchObject({
      id: "message-1:request-1",
      provider: "claude",
      model: "claude-test",
      inputTokens: 10,
      outputTokens: 4,
      cacheReadTokens: 3,
      cacheWriteTokens: 2,
    });
    expect(JSON.stringify(parsed)).not.toContain("private prompt");
  });

  it("preserves an explicitly reported zero as a real record", () => {
    const parsed = parseClaudeUsageLine(
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-12-01T10:00:00Z",
        requestId: "zero-request",
        message: {
          id: "zero-message",
          model: "claude-test",
          usage: {
            input_tokens: 0,
            output_tokens: 0,
          },
        },
      }),
    );
    expect(parsed).toMatchObject({
      id: "zero-message:zero-request",
      inputTokens: 0,
      outputTokens: 0,
    });
    expect(parsed).not.toBeNull();
  });

  it("uses Codex stable response IDs and subtracts cached subsets", () => {
    const parsed = parseCodexUsageLine(
      JSON.stringify({
        type: "token_usage_record",
        timestamp: "2026-12-01T10:00:00Z",
        payload: {
          response_id: "response-1",
          usage: {
            input_tokens: 20,
            cached_input_tokens: 5,
            cache_write_input_tokens: 3,
            output_tokens: 7,
          },
        },
      }),
      "codex-test",
    );
    expect(parsed).toMatchObject({
      id: "response-1",
      provider: "codex",
      inputTokens: 12,
      outputTokens: 7,
      cacheReadTokens: 5,
      cacheWriteTokens: 3,
    });
    expect(
      parseCodexUsageLine(
        JSON.stringify({ type: "token_usage_record", payload: { usage: {} } }),
        "codex-test",
      ),
    ).toBeNull();
  });

  it("normalizes Muse's inclusive cache subset and microsecond timestamps", () => {
    const parsed = parseMuseUsageLine(
      JSON.stringify({
        schema_version: 1,
        record_type: "event",
        payload_type: "runtime.session",
        payload_schema_version: 1,
        id: "event-1",
        recorded_at: 1_798_500_000_000_000,
        stream: { kind: "session", id: "session-1" },
        payload: {
          source_run_record_id: "run-1",
          event: {
            kind: "model_completed",
            model: "muse-test",
            usage: {
              input_tokens: 20,
              cached_tokens: 5,
              cache_write_tokens: 2,
              output_tokens: 8,
            },
          },
        },
      }),
    );
    expect(parsed).toMatchObject({
      id: "run-1",
      provider: "muse",
      inputTokens: 13,
      cacheReadTokens: 5,
      cacheWriteTokens: 2,
      outputTokens: 8,
    });
    expect(parsed && Date.parse(parsed.timestamp)).toBe(1_798_500_000_000);
  });

  it("reads Pi assistant usage but excludes message content", () => {
    const parsed = parseProviderUsageJsonl(
      JSON.stringify({
        type: "message",
        id: "pi-1",
        timestamp: "2026-12-01T10:00:00Z",
        message: {
          role: "assistant",
          model: "pi-test",
          usage: {
            input: 10,
            output: 2,
            cacheRead: 3,
            cacheWrite: 1,
          },
          content: [{ text: "private prompt" }],
        },
      }),
      10,
    );
    expect(parsed.records[0]).toMatchObject({ provider: "pi", inputTokens: 10, outputTokens: 2 });
    expect(JSON.stringify(parsed.records)).not.toContain("private prompt");
  });

  it("reads only explicit Cursor assistant transcript token counters", () => {
    const parsed = parseCursorUsageLine(
      JSON.stringify({
        role: "assistant",
        timestamp: Date.parse("2026-12-01T10:00:00Z") / 1_000,
        message: {
          id: "cursor-response",
          model: "cursor-model",
          usage: {
            message_id: "cursor-usage-response",
            input_tokens: 10,
            output_tokens: 3,
            cache_read_input_tokens: 2,
            cache_creation_input_tokens: 1,
          },
          content: [{ text: "private transcript content" }],
        },
      }),
      "project/transcript.jsonl",
    );
    expect(parsed).toMatchObject({
      provider: "cursor",
      inputTokens: 10,
      outputTokens: 3,
      cacheReadTokens: 2,
      cacheWriteTokens: 1,
      timestamp: "2026-12-01T10:00:00.000Z",
    });
    expect(JSON.stringify(parsed)).not.toContain("private transcript content");
    expect(
      parseCursorUsageLine(
        JSON.stringify({ role: "assistant", message: { text: "no counters" } }),
        "session.jsonl",
      ),
    ).toBeNull();
  });

  it("reads Copilot persisted shutdown model metrics as aggregate-only local history", () => {
    const parsed = parseCopilotShutdownLine(
      JSON.stringify({
        type: "session.shutdown",
        id: "shutdown-1",
        timestamp: "2026-12-01T10:00:00Z",
        data: {
          sessionStartTime: Date.parse("2026-12-01T09:00:00Z"),
          modelMetrics: {
            "copilot-model": {
              usage: { inputTokens: 9, outputTokens: 3, cacheReadTokens: 1, cacheWriteTokens: 0 },
              tokenDetails: {
                input: { tokenCount: 10 },
                output: { tokenCount: 4 },
                cache_read: { tokenCount: 2 },
                cache_write: { tokenCount: 1 },
              },
            },
          },
        },
      }),
      "copilot-session",
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      provider: "copilot",
      granularity: "aggregate",
      inputTokens: 10,
      outputTokens: 4,
      cacheReadTokens: 2,
      cacheWriteTokens: 1,
      periodStart: "2026-12-01T09:00:00.000Z",
    });
    expect(
      parseCopilotShutdownLine(
        JSON.stringify({ type: "session.shutdown", ephemeral: true, data: {} }),
        "copilot-session",
      ),
    ).toEqual([]);
    expect(
      parseCopilotShutdownLine(
        JSON.stringify({
          type: "session.shutdown",
          timestamp: "2026-12-01T10:00:00Z",
          data: { modelMetrics: {} },
        }),
        "copilot-session",
      ),
    ).toEqual([]);
  });

  it("converts cumulative Copilot checkpoints to non-overlapping deltas", () => {
    const first = parseCopilotShutdownLine(
      JSON.stringify({
        type: "session.shutdown",
        id: "checkpoint-1",
        timestamp: "2026-12-01T10:00:00Z",
        data: {
          modelMetrics: {
            model: {
              usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 1 },
            },
          },
        },
      }),
      "session-a",
    )[0]!;
    const second = parseCopilotShutdownLine(
      JSON.stringify({
        type: "session.shutdown",
        id: "checkpoint-2",
        timestamp: "2026-12-01T11:00:00Z",
        data: {
          modelMetrics: {
            model: {
              usage: { inputTokens: 15, outputTokens: 7, cacheReadTokens: 4, cacheWriteTokens: 1 },
            },
          },
        },
      }),
      "session-a",
    )[0]!;
    expect(copilotCheckpointDelta(second, first)).toMatchObject({
      inputTokens: 5,
      outputTokens: 2,
      cacheReadTokens: 2,
      cacheWriteTokens: 0,
    });
    expect(copilotCheckpointDelta(first, second)).toMatchObject({
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 2,
      cacheWriteTokens: 1,
    });
  });

  it("reads OpenCode assistant metadata with disjoint cache totals", () => {
    const parsed = parseOpenCodeUsageRecord(
      {
        role: "assistant",
        id: "message-1",
        tokens: {
          input: 11,
          output: 4,
          reasoning: 2,
          cache: { read: 3, write: 1 },
        },
        model: { id: "opencode-test" },
        time: { created: 1_798_500_000_000 },
      },
      { id: "message-1", created: 1_798_500_000_000 },
    );
    expect(parsed).toMatchObject({
      provider: "opencode",
      model: "opencode-test",
      inputTokens: 11,
      outputTokens: 6,
      cacheReadTokens: 3,
      cacheWriteTokens: 1,
    });
  });
});

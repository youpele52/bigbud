import { describe, expect, it } from "vitest";
import { createCodexCheckpointCollector } from "./externalUsage.codexCheckpoints.ts";

const session = (id: string, extra: Record<string, unknown> = {}) => ({
  type: "session_meta",
  payload: { id, ...extra },
});
const checkpoint = (total: number) => ({
  type: "event_msg",
  payload: {
    type: "token_count",
    info: { total_token_usage: { total_tokens: total } },
  },
});

function observeFile(
  collector: ReturnType<typeof createCodexCheckpointCollector>,
  rows: unknown[],
) {
  collector.beginFile();
  for (const row of rows) collector.observe(row);
  collector.endFile();
}

describe("Codex cumulative-only checkpoints", () => {
  it("keeps the largest reported total per stable root session without inventing fields", () => {
    const collector = createCodexCheckpointCollector();
    observeFile(collector, [
      session("00000000-0000-4000-8000-000000000001"),
      { type: "turn_context", payload: { model: "gpt-5-codex" } },
      checkpoint(10_000),
      checkpoint(12_000),
      checkpoint(12_000),
    ]);

    expect(collector.records()).toMatchObject([
      {
        provider: "codex",
        reportedTokens: 12_000,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        unclassifiedTokens: 12_000,
        granularity: "aggregate",
        timestamp: null,
        model: "gpt-5-codex",
      },
    ]);
    expect(collector.partial).toBe(false);
  });

  it("keeps unknown model null and rejects sessions without stable metadata", () => {
    const collector = createCodexCheckpointCollector();
    observeFile(collector, [checkpoint(99)]);
    observeFile(collector, [session("00000000-0000-4000-8000-000000000007"), checkpoint(50)]);

    expect(collector.records()).toMatchObject([{ reportedTokens: 50, model: null }]);
    expect(collector.partial).toBe(true);
  });

  it("disqualifies cumulative fallback when any response-ledger row exists", () => {
    const collector = createCodexCheckpointCollector();
    const id = "00000000-0000-4000-8000-000000000002";
    observeFile(collector, [
      session(id),
      checkpoint(12_000),
      { type: "token_usage_record", payload: { response_id: "response-1", usage: {} } },
    ]);

    expect(collector.records()).toEqual([]);
    expect(collector.partial).toBe(false);
  });

  it("ignores legacy ledger rows without session metadata and null rate-limit snapshots", () => {
    const collector = createCodexCheckpointCollector();
    observeFile(collector, [
      { type: "token_usage_record", payload: { response_id: "response-1", usage: {} } },
    ]);
    observeFile(collector, [
      session("00000000-0000-4000-8000-000000000008"),
      { type: "event_msg", payload: { type: "token_count", info: null } },
    ]);

    expect(collector.records()).toEqual([]);
    expect(collector.partial).toBe(false);
  });

  it("rejects copied session identity and fork/child metadata", () => {
    const collector = createCodexCheckpointCollector();
    const copiedId = "00000000-0000-4000-8000-000000000003";
    observeFile(collector, [session(copiedId), checkpoint(12_000)]);
    observeFile(collector, [session(copiedId), checkpoint(15_000)]);
    observeFile(collector, [
      session("00000000-0000-4000-8000-000000000004", {
        parent_thread_id: copiedId,
      }),
      checkpoint(20_000),
    ]);
    observeFile(collector, [
      session("00000000-0000-4000-8000-000000000009", {
        source: { subagent: { thread_id: copiedId } },
      }),
      checkpoint(20_000),
    ]);

    expect(collector.records()).toEqual([]);
    expect(collector.partial).toBe(true);
  });

  it("rejects files that change session identity and unsafe reported totals", () => {
    const collector = createCodexCheckpointCollector();
    observeFile(collector, [
      session("00000000-0000-4000-8000-000000000005"),
      checkpoint(10),
      session("00000000-0000-4000-8000-000000000006"),
      checkpoint(Number.MAX_SAFE_INTEGER + 1),
    ]);

    expect(collector.records()).toEqual([]);
    expect(collector.partial).toBe(true);
  });
});

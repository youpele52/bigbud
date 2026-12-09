import { describe, expect, it } from "vitest";
import type { ExternalUsageRecord } from "./externalUsage.parse";
import { buildExternalUsageSummary } from "./externalUsage.summary";
import { mergeExternalUsageSummaries } from "./externalUsage.summary.merge";

const records: ReadonlyArray<ExternalUsageRecord> = [
  {
    id: "claude-1",
    timestamp: "2026-12-01T10:20:00.000Z",
    provider: "claude",
    model: "claude-sonnet-4-5",
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 2,
    cacheWriteTokens: 1,
  },
  {
    id: "pi-1",
    timestamp: "2026-12-01T11:25:00.000Z",
    provider: "pi",
    model: "gpt-5",
    inputTokens: 20,
    outputTokens: 3,
    cacheReadTokens: 4,
    cacheWriteTokens: 0,
  },
  {
    id: "old-record",
    timestamp: "2026-11-01T11:25:00.000Z",
    provider: "pi",
    model: "gpt-5",
    inputTokens: 100,
    outputTokens: 40,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  },
];

const available = [
  {
    provider: "claude",
    status: "available",
    responseCount: 1,
    detail: "Parsed local responses.",
  },
  {
    provider: "pi",
    status: "available",
    responseCount: 2,
    detail: "Parsed local responses.",
  },
] as const;

describe("external Usage summary", () => {
  it("builds range buckets and provider/model splits in the existing Usage shape", () => {
    const summary = buildExternalUsageSummary({
      records,
      providers: available,
      range: "24h",
      generatedAt: new Date("2026-12-01T12:00:00.000Z"),
      partial: false,
    });
    expect(summary.responseCount).toBe(2);
    expect(summary.summary.range).toBe("24h");
    expect(summary.summary.totals).toMatchObject({
      usedTokens: 45,
      inputTokens: 30,
      cachedInputTokens: 7,
      outputTokens: 8,
      turnCount: 0,
    });
    expect(summary.summary.providers.map(({ id, usedTokens }) => [id, usedTokens])).toEqual([
      ["pi", 27],
      ["claude", 18],
    ]);
    expect(summary.summary.models.map(({ id, usedTokens }) => [id, usedTokens])).toEqual([
      ["gpt-5", 27],
      ["claude-sonnet-4-5", 18],
    ]);
    expect(summary.summary.buckets).toHaveLength(2);
    expect(summary.summary.buckets.reduce((sum, bucket) => sum + bucket.usedTokens, 0)).toBe(
      summary.summary.totals.usedTokens,
    );
    expect(
      summary.summary.buckets
        .flatMap((bucket) => bucket.providers ?? [])
        .reduce((sum, share) => sum + share.usedTokens, 0),
    ).toBe(45);
  });

  it("reconciles authoritative totals, classified token mix, splits, and undated aggregates", () => {
    const summary = buildExternalUsageSummary({
      records: [
        {
          id: "total-only",
          timestamp: "2026-12-01T10:00:00.000Z",
          provider: "pi",
          model: "pi-model",
          inputTokens: 5,
          outputTokens: 2,
          cacheReadTokens: 1,
          cacheWriteTokens: 0,
          reportedTokens: 20,
          unclassifiedTokens: 12,
        },
        {
          id: "undated-total",
          timestamp: null,
          provider: "copilot",
          model: "copilot-model",
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reportedTokens: 4,
          unclassifiedTokens: 4,
          granularity: "aggregate",
        },
      ],
      providers: [],
      range: "all",
      generatedAt: new Date("2026-12-02T00:00:00.000Z"),
      partial: false,
    });
    expect(summary.summary.totals).toMatchObject({ usedTokens: 24 });
    expect(summary.summary.totals.tokenMix).toEqual({
      inputTokens: 5,
      cacheReadTokens: 1,
      cacheWriteTokens: 0,
      outputTokens: 2,
      unclassifiedTokens: 16,
    });
    expect(
      summary.summary.providers.map(({ usedTokens }) => usedTokens).reduce((a, b) => a + b),
    ).toBe(24);
    expect(summary.summary.buckets.reduce((sum, bucket) => sum + bucket.usedTokens, 0)).toBe(20);
  });

  it("rejects future-dated aggregate snapshots without blocking undated All totals", () => {
    const summary = buildExternalUsageSummary({
      records: [
        {
          id: "future-aggregate",
          timestamp: "2026-12-03T00:00:00.000Z",
          granularity: "aggregate",
          provider: "copilot",
          model: "future-model",
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reportedTokens: 50,
          unclassifiedTokens: 50,
        },
        {
          id: "undated-aggregate",
          timestamp: null,
          granularity: "aggregate",
          provider: "pi",
          model: "undated-model",
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reportedTokens: 7,
          unclassifiedTokens: 7,
        },
      ],
      providers: [],
      range: "all",
      generatedAt: new Date("2026-12-02T00:00:00.000Z"),
      partial: false,
    });
    expect(summary.summary.totals.usedTokens).toBe(7);
    expect(summary.summary.buckets).toEqual([]);
    expect(summary.summary.providers.map(({ id }) => id)).toEqual(["pi"]);
  });

  it("keeps aggregate intervals whole at the selected range boundary", () => {
    const summary = buildExternalUsageSummary({
      records: [
        {
          id: "overlap",
          timestamp: "2026-11-30T12:30:00.000Z",
          periodStart: "2026-11-30T11:30:00.000Z",
          granularity: "aggregate",
          provider: "claude",
          model: "claude-sonnet-4-5",
          inputTokens: 100,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
        {
          id: "whole",
          timestamp: "2026-11-30T14:00:00.000Z",
          periodStart: "2026-11-30T13:00:00.000Z",
          granularity: "aggregate",
          provider: "claude",
          model: "claude-sonnet-4-5",
          inputTokens: 5,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
        {
          id: "cross-bucket",
          timestamp: "2026-11-30T15:30:00.000Z",
          periodStart: "2026-11-30T14:30:00.000Z",
          granularity: "aggregate",
          provider: "claude",
          model: "claude-sonnet-4-5",
          inputTokens: 8,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
      ],
      providers: [
        { provider: "claude", status: "available", responseCount: null, detail: "Aggregate." },
      ],
      range: "24h",
      generatedAt: new Date("2026-12-01T12:00:00.000Z"),
      partial: false,
    });
    expect(summary.responseCount).toBe(0);
    expect(summary.summary.totals.usedTokens).toBe(0);
    expect(summary.summary.totals.accounting?.partial).toBe(true);
    expect(summary.summary.buckets).toHaveLength(0);
    expect(summary.summary.providers).toHaveLength(0);
  });

  it("keeps Copilot shutdown aggregates split-only without chart timestamps", () => {
    const summary = buildExternalUsageSummary({
      records: [
        {
          id: "copilot-session:model",
          timestamp: "2026-12-01T10:00:00.000Z",
          periodStart: "2026-12-01T09:00:00.000Z",
          granularity: "aggregate",
          provider: "copilot",
          model: "copilot-model",
          inputTokens: 7,
          outputTokens: 4,
          cacheReadTokens: 2,
          cacheWriteTokens: 1,
        },
      ],
      providers: [
        {
          provider: "copilot",
          status: "available",
          responseCount: null,
          granularity: "aggregate",
          detail: "Session totals.",
        },
      ],
      range: "all",
      generatedAt: new Date("2026-12-01T12:00:00.000Z"),
      partial: false,
    });
    expect(summary.summary.totals.usedTokens).toBe(14);
    expect(summary.summary.buckets).toHaveLength(0);
    expect(summary.summary.providers).toMatchObject([{ id: "copilot", usedTokens: 14 }]);
    expect(summary.responseCount).toBe(0);
  });

  it("excludes future timestamps even in the All view", () => {
    const { summary } = buildExternalUsageSummary({
      records,
      providers: available,
      range: "all",
      generatedAt: new Date("2026-01-01"),
      partial: false,
    });
    expect(summary.totals.usedTokens).toBe(0);
    expect(summary.providers).toEqual([]);
    expect(summary.buckets).toEqual([]);
  });

  it("marks partial external coverage and excludes unavailable data from token totals", () => {
    const summary = buildExternalUsageSummary({
      records,
      providers: [
        ...available,
        { provider: "codex", status: "unsupported", responseCount: null, detail: "Unsupported." },
      ],
      range: "7d",
      generatedAt: new Date("2026-12-01T12:00:00.000Z"),
      partial: true,
    });
    expect(summary.summary.totals.usedTokens).toBe(45);
    expect(summary.summary.totals.accounting?.partial).toBe(true);
    expect(summary.summary.providers.some(({ id }) => id === "codex")).toBe(false);
  });
});

describe("compact progressive summary merging", () => {
  const empty = buildExternalUsageSummary({
    records: [],
    providers: [],
    range: "all",
    generatedAt: new Date("2026-12-01T00:00:00Z"),
    partial: false,
  }).summary;

  it("rejects unsafe integer totals instead of publishing wrapped or saturated values", () => {
    const huge = { ...empty, totals: { ...empty.totals, usedTokens: Number.MAX_SAFE_INTEGER } };
    const one = { ...empty, totals: { ...empty.totals, usedTokens: 1 } };
    expect(() => mergeExternalUsageSummaries(huge, one)).toThrow("safe integer bounds");
  });

  it("bounds provider/model breakdown cardinality", () => {
    const providers = Array.from({ length: 2_048 }, (_, index) => ({
      id: `provider-${index}`,
      label: `provider-${index}`,
      usedTokens: 0,
      turnCount: 0,
    }));
    const many = { ...empty, providers };
    const extra = {
      ...empty,
      providers: [{ id: "one-more", label: "one-more", usedTokens: 0, turnCount: 0 }],
    };
    expect(() => mergeExternalUsageSummaries(many, extra)).toThrow("breakdown exceeded its bound");
  });
});

import { describe, expect, it } from "vitest";
import type { ServerUsageSummaryResult } from "@bigbud/contracts/server/usage.ts";
import { selectUsageDataset } from "./UsageDataset.selection";

function summary(input: {
  readonly usedTokens: number;
  readonly provider: string;
  readonly model: string;
  readonly bucketStart: string;
}): ServerUsageSummaryResult {
  const totals = {
    usedTokens: input.usedTokens,
    inputTokens: input.usedTokens,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    turnCount: 0,
  };
  return {
    range: "7d",
    generatedAt: "2026-12-01T10:00:00Z",
    historyStatus: "ready",
    providerCoverage: [],
    totals,
    buckets: [
      {
        ...totals,
        bucketStart: input.bucketStart,
        providers: [{ id: input.provider, usedTokens: input.usedTokens }],
        models: [{ id: input.model, usedTokens: input.usedTokens }],
      },
    ],
    providers: [
      { id: input.provider, label: input.provider, usedTokens: input.usedTokens, turnCount: 0 },
    ],
    models: [{ id: input.model, label: input.model, usedTokens: input.usedTokens, turnCount: 0 }],
    favoriteProvider: null,
    favoriteModel: null,
    favoriteMode: null,
    streakDays: 0,
  };
}

const bigbudSummary = summary({
  usedTokens: 1_000,
  provider: "codex",
  model: "internal-model",
  bucketStart: "2026-11-30T00:00:00Z",
});
const providerSummary = summary({
  usedTokens: 27,
  provider: "claudeAgent",
  model: "external-model",
  bucketStart: "2026-12-01T00:00:00Z",
});

describe("selectUsageDataset", () => {
  it("keeps bigbud and provider summaries exclusive in totals, buckets, and breakdowns", () => {
    const internal = selectUsageDataset("bigbud", bigbudSummary, providerSummary)!;
    expect(internal.totals.usedTokens).toBe(1_000);
    expect(internal.buckets).toEqual(bigbudSummary.buckets);
    expect(internal.providers.map(({ id }) => id)).toEqual(["codex"]);
    expect(internal.models.map(({ id }) => id)).toEqual(["internal-model"]);

    const providers = selectUsageDataset("providers", bigbudSummary, providerSummary)!;
    expect(providers.totals.usedTokens).toBe(27);
    expect(providers.buckets).toEqual(providerSummary.buckets);
    expect(providers.buckets[0]?.providers?.[0]?.id).toBe("claudeAgent");
    expect(providers.providers.map(({ id }) => id)).toEqual(["claudeAgent"]);
    expect(providers.models.map(({ id }) => id)).toEqual(["external-model"]);
    expect(
      providers.buckets.some(({ bucketStart }) => bucketStart === "2026-11-30T00:00:00Z"),
    ).toBe(false);
  });

  it("does not fall back to bigbud when provider data is empty or unavailable", () => {
    const emptyProviders = summary({
      usedTokens: 0,
      provider: "unknown",
      model: "unknown",
      bucketStart: "2026-12-01T00:00:00Z",
    });
    const unavailable: ServerUsageSummaryResult = {
      ...emptyProviders,
      buckets: [],
      providers: [],
      models: [],
      favoriteProvider: null,
      favoriteModel: null,
    };
    expect(selectUsageDataset("providers", bigbudSummary, unavailable)).toBeNull();
  });
});

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { UsageBucketInspector } from "./UsageBucketInspector";

const detail = {
  bucket: {
    accounting: {
      source: "provider-reported" as const,
      partial: false,
      legacy: false,
      reportedTokens: 42,
      estimatedTokens: 0,
      inputTokens: 30,
      outputTokens: 12,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
    },
    bucketStart: "2026-12-01T10:00:00Z",
    empty: false,
    providers: [{ id: "claudeAgent", usedTokens: 42 }],
    models: [{ id: "claude-sonnet-4-5", usedTokens: 42 }],
    usedTokens: 42,
    inputTokens: 30,
    cachedInputTokens: 0,
    outputTokens: 12,
    reasoningOutputTokens: 0,
    turnCount: 0,
  },
  shareOfRange: 1,
  rank: 1,
  activeBuckets: 1,
  tokensPerTurn: null,
  topProviderId: "claudeAgent",
  topModelId: "claude-sonnet-4-5",
};

describe("UsageBucketInspector", () => {
  it("suppresses turns and per-turn metrics for provider response logs", () => {
    const html = renderToStaticMarkup(
      <UsageBucketInspector
        detail={detail}
        range="24h"
        providerLabel="Claude"
        modelLabel="Claude Sonnet 4.5"
        showTurnMetrics={false}
        onClear={() => undefined}
      />,
    );
    expect(html).not.toContain(">Turns<");
    expect(html).not.toContain("Per turn");
    expect(html).toContain("Source");
    expect(html).toContain("Reported");
  });
});

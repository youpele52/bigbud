import type { ServerUsageSummaryResult } from "@bigbud/contracts/server/usage.ts";

export type UsageDatasetSource = "bigbud" | "providers";

export function hasProviderUsageForRange(summary: ServerUsageSummaryResult | null) {
  return Boolean(
    summary &&
    (summary.totals.usedTokens > 0 ||
      summary.providers.length > 0 ||
      summary.models.length > 0 ||
      summary.buckets.length > 0),
  );
}

/** Sources are mutually exclusive. Provider mode never adds or falls back to bigbud data. */
export function selectUsageDataset(
  source: UsageDatasetSource,
  bigbud: ServerUsageSummaryResult | null,
  providers: ServerUsageSummaryResult | null,
): ServerUsageSummaryResult | null {
  if (source === "bigbud") return bigbud;
  return hasProviderUsageForRange(providers) ? providers : null;
}

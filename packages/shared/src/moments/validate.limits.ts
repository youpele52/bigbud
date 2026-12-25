/** Section 6 limits, mirroring `crates/bigbud-moments/src/validate/limits.rs`. */
export const MOMENTS_LIMITS = {
  maxFeedBytes: 64 * 1024,
  maxMoments: 50,
  maxRetiredIds: 200,
  maxIdChars: 64,
  minWeight: 1,
  maxWeight: 10,
  maxTitleChars: 80,
  maxBodyChars: 240,
  maxCtaLabelChars: 32,
  maxPrefillChars: 500,
  maxRouteChars: 128,
  maxPaletteColors: 4,
  maxAudienceItems: 16,
  maxAudienceTokenChars: 35,
  /** How far `generatedAt` may run ahead of the checking clock (servers, builds). */
  maxGeneratedAtSkewHours: 24,
} as const;

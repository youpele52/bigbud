import { DEFAULT_READBACK_MODE, SPEAKING_RATE } from "@bigbud/shared/voiceReadback";
import type { ReadbackPreferences } from "@bigbud/contracts/voice";

export const defaultReadback: ReadbackPreferences = {
  enabled: true,
  acknowledged: false,
  mode: DEFAULT_READBACK_MODE,
  voice: null,
  rate: 1,
  includeInlineCode: true,
  includeCode: false,
  includePaths: true,
  includeUrls: true,
};

/**
 * Saved readback from `voice.json`. The release that made Summary the default also began
 * writing `useChatModelFallback`, so only those files can hold an inherited Summary: they move
 * to Full once. The key is no longer written, so the move never repeats.
 */
export function savedReadback(patch: unknown): ReadbackPreferences {
  const { useChatModelFallback, ...saved } = parseReadbackPreferences(patch);
  return {
    ...defaultReadback,
    ...saved,
    ...(useChatModelFallback === undefined ? {} : { mode: "full" as const }),
  };
}

/** Readback to persist: the deprecated key is accepted on input but never written. */
export function persistedReadback(patch: unknown): ReadbackPreferences {
  const { useChatModelFallback: _deprecated, ...next } = parseReadbackPreferences(patch);
  return { ...defaultReadback, ...next };
}

export function parseReadbackPreferences(patch: unknown): Partial<ReadbackPreferences> {
  if (!patch || typeof patch !== "object" || Array.isArray(patch))
    throw new Error("Invalid readback preferences");

  const validKeys = new Set<keyof ReadbackPreferences>([
    "enabled",
    "acknowledged",
    "mode",
    "useChatModelFallback",
    "voice",
    "rate",
    "includeInlineCode",
    "includeCode",
    "includePaths",
    "includeUrls",
  ]);
  for (const [key, value] of Object.entries(patch)) {
    if (!validKeys.has(key as keyof ReadbackPreferences))
      throw new Error("Unknown readback preference");
    if (
      (key === "enabled" ||
        key === "acknowledged" ||
        key === "useChatModelFallback" ||
        key === "includeInlineCode" ||
        key === "includeCode" ||
        key === "includePaths" ||
        key === "includeUrls") &&
      typeof value === "boolean"
    )
      continue;
    if (key === "mode" && (value === "full" || value === "summary")) continue;
    if (
      key === "voice" &&
      (value === null ||
        (typeof value === "string" &&
          value.length > 0 &&
          Buffer.byteLength(value, "utf8") <= 512 &&
          !value.includes("\0")))
    )
      continue;
    if (
      key === "rate" &&
      typeof value === "number" &&
      Number.isFinite(value) &&
      value >= SPEAKING_RATE.min &&
      value <= SPEAKING_RATE.max
    )
      continue;
    throw new Error("Unsupported readback preference");
  }
  return patch as Partial<ReadbackPreferences>;
}

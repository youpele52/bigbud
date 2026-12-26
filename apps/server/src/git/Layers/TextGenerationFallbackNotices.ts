import { randomUUID } from "node:crypto";
import type { TextGenerationFallbackNotice } from "@bigbud/contracts/server/metadataWarnings.ts";
import { Effect, Layer } from "effect";

import {
  TextGenerationFallbackNotices,
  type TextGenerationFallbackNoticesShape,
} from "../Services/TextGenerationFallbackNotices.ts";

const MAX_PENDING = 10;
/** A failing model is announced at most once per window, however many operations fall back. */
export const FALLBACK_NOTICE_INTERVAL_MS = 60 * 60 * 1000;

export function makeTextGenerationFallbackNotices(
  now: () => number = Date.now,
): TextGenerationFallbackNoticesShape {
  let pending: TextGenerationFallbackNotice[] = [];
  const lastShown = new Map<string, number>();
  return {
    report: ({ failed, used }) =>
      Effect.sync(() => {
        const key = JSON.stringify([failed.provider, failed.model]);
        const at = now();
        const previous = lastShown.get(key);
        if (previous !== undefined && at - previous < FALLBACK_NOTICE_INTERVAL_MS) return;
        lastShown.set(key, at);
        if (lastShown.size > 64) lastShown.delete(lastShown.keys().next().value!);
        pending.push({ id: randomUUID(), failed, used, createdAt: new Date(at).toISOString() });
        if (pending.length > MAX_PENDING) pending = pending.slice(-MAX_PENDING);
      }),
    claim: Effect.sync(() => {
      const claimed = pending;
      pending = [];
      return claimed;
    }),
  };
}

export const TextGenerationFallbackNoticesLive = Layer.sync(TextGenerationFallbackNotices, () =>
  makeTextGenerationFallbackNotices(),
);

/**
 * Built-in moments shipped with this build (`bundled.generated.json`, written
 * by `bun run moments:bundle`). Validated like a feed, requiring `window.to`;
 * a file that fails validation yields no built-in moments instead of throwing.
 */
import type { Moment } from "@bigbud/contracts/moments/feed";

import bundledFeed from "./bundled.generated.json" with { type: "json" };
import { validateMomentsFeedValue, type MomentsFeedValidation } from "./validate";

export function loadBundledMoments(value: unknown = bundledFeed): {
  readonly moments: readonly Moment[];
  readonly validation: MomentsFeedValidation;
} {
  const validation = validateMomentsFeedValue(value, { requireWindowEnd: true });
  return { moments: validation.ok ? validation.feed.moments : [], validation };
}

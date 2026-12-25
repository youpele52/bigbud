/**
 * Build-time home moment for the marketing site. The committed feed
 * (`public/moments/v1/feed.json`) is validated strictly — an invalid feed fails
 * the build — then filtered to moments live at build time whose
 * `audience.platforms` names `marketing` explicitly (moments without an audience
 * are written for the app, not the site), and one is picked (weighted) and rendered with the shared presets. Picking at
 * build time keeps the page free of JavaScript and layout shift; every publish
 * redeploys the site, so the pick follows the latest feed.
 */
import { renderMomentMarkup } from "@bigbud/moments-ui/dom";
import { resolveMomentCta } from "@bigbud/shared/moments/cta";
import { filterEligibleMoments } from "@bigbud/shared/moments/filter";
import { pickMoment } from "@bigbud/shared/moments/pick";
import { validateMomentsFeedText } from "@bigbud/shared/moments/validate";

export interface HomeMoment {
  readonly id: string;
  /** Escaped layer and banner markup from `@bigbud/moments-ui/dom`. */
  readonly markup: string;
}

export interface SelectHomeMomentOptions {
  readonly now: Date;
  /** `[0, 1)`, like `Math.random`. */
  readonly random: () => number;
}

/**
 * Validates the feed text; throws (failing the build) when it is invalid. With `now`, a
 * `generatedAt` more than 24 hours ahead of it is invalid too (it would block later fixes).
 */
export function readMarketingFeed(feedText: string, now?: Date) {
  const validation = validateMomentsFeedText(feedText, now ? { now } : {});
  if (!validation.ok) {
    const details = validation.issues
      .slice(0, 10)
      .map((issue) => `${issue.path || "feed"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid moments feed (${validation.failure}): ${details}`);
  }
  return validation.feed;
}

/** The moment to render on the home page, or `null` when no marketing moment is live. */
export function selectHomeMoment(
  feedText: string,
  { now, random }: SelectHomeMomentOptions,
): HomeMoment | null {
  const feed = readMarketingFeed(feedText, now);
  const forMarketing = feed.moments.filter((moment) =>
    moment.audience?.platforms?.includes("marketing"),
  );
  const eligible = filterEligibleMoments(forMarketing, { now, platform: "marketing" });
  const moment = pickMoment(eligible, { random });
  if (!moment) return null;
  const cta = resolveMomentCta(moment.cta, "marketing");
  const link = cta?.action.type === "url" ? { label: cta.label, href: cta.action.href } : undefined;
  return { id: moment.id, markup: renderMomentMarkup(moment, { link }) };
}

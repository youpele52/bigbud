/**
 * Client eligibility filter, mirroring `crates/bigbud-moments/src/filter.rs`:
 * keep moments whose window contains now and whose audience matches.
 */
import type {
  Moment,
  MomentAudience,
  MomentHemisphere,
  MomentPlatform,
} from "@bigbud/contracts/moments/feed";

import { compareMomentSemver, parseMomentSemver, type MomentSemver } from "./semver";
import { momentWindowContains } from "./time";

export interface MomentFilterContext {
  readonly now: Date;
  readonly platform: MomentPlatform;
  readonly channel?: string | undefined;
  /** The app version (SemVer); audiences with version bounds need it. */
  readonly version?: string | undefined;
  /** BCP 47 locale such as `en-GB`. */
  readonly locale?: string | undefined;
  /** Usually from `hemisphereFromTimeZone` in `@bigbud/shared/moments/local`. */
  readonly hemisphere?: MomentHemisphere | undefined;
}

/** `en` matches `en` and `en-GB`, case-insensitively. */
export function momentLocaleMatches(entry: string, locale: string): boolean {
  const wanted = entry.toLowerCase();
  const actual = locale.toLowerCase();
  return actual === wanted || actual.startsWith(`${wanted}-`);
}

function versionBoundHolds(
  bound: string | undefined,
  version: MomentSemver | undefined,
  below: boolean,
): boolean {
  if (bound === undefined) return true;
  const parsed = parseMomentSemver(bound);
  if (!parsed || !version) return false;
  const ordering = compareMomentSemver(version, parsed);
  return below ? ordering <= 0 : ordering >= 0;
}

function audienceMatches(audience: MomentAudience, context: MomentFilterContext): boolean {
  const { channel, locale, hemisphere } = context;
  const version = context.version === undefined ? undefined : parseMomentSemver(context.version);
  return (
    (audience.platforms === undefined || audience.platforms.includes(context.platform)) &&
    (audience.channels === undefined ||
      (channel !== undefined && audience.channels.includes(channel))) &&
    (audience.locales === undefined ||
      (locale !== undefined &&
        audience.locales.some((entry) => momentLocaleMatches(entry, locale)))) &&
    (audience.hemisphere === undefined || audience.hemisphere === hemisphere) &&
    versionBoundHolds(audience.minVersion, version, false) &&
    versionBoundHolds(audience.maxVersion, version, true)
  );
}

export function isMomentEligible(moment: Moment, context: MomentFilterContext): boolean {
  return (
    momentWindowContains(moment.window, context.now) &&
    (moment.audience === undefined || audienceMatches(moment.audience, context))
  );
}

/** The eligible pool, in input order. */
export function filterEligibleMoments(
  moments: readonly Moment[],
  context: MomentFilterContext,
): Moment[] {
  return moments.filter((moment) => isMomentEligible(moment, context));
}

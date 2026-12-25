/**
 * Web-only local triggers (v1), as pure functions. Hosts merge the result into
 * the server's pool before filtering; local moments target `desktop` only.
 *
 * - App update: after the app version moves forward, a high-weight moment with
 *   a What's New CTA. The host records the new version as seen once it has
 *   had its first eligible new chat.
 * - Season start: the first week of a meteorological season (1 March, June,
 *   September, December), hemisphere-aware; an unknown hemisphere yields none.
 */
import type { Moment, MomentHemisphere } from "@bigbud/contracts/moments/feed";

import { hemisphereFromTimeZone, viewerHemisphere, viewerTimeZone } from "./local.hemisphere";
import { compareMomentSemver, parseMomentSemver } from "./semver";
import { formatMomentUtc } from "./time";
import { MOMENTS_LIMITS } from "./validate.limits";

export { hemisphereFromTimeZone, viewerHemisphere, viewerTimeZone };

const LOCAL_AUDIENCE = { platforms: ["desktop"] } as const;

function toIdPart(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function makeId(prefix: string, suffix: string): string {
  return `${prefix}-${toIdPart(suffix)}`.slice(0, MOMENTS_LIMITS.maxIdChars).replace(/-+$/, "");
}

export interface AppUpdateMomentInput {
  readonly now: Date;
  readonly currentVersion: string;
  /** The version the user last had; `undefined` on a fresh install (no moment). */
  readonly lastSeenVersion: string | undefined;
}

export function appUpdateMoment(input: AppUpdateMomentInput): Moment | undefined {
  const current = parseMomentSemver(input.currentVersion);
  const last =
    input.lastSeenVersion === undefined ? undefined : parseMomentSemver(input.lastSeenVersion);
  if (!current || !last || compareMomentSemver(current, last) <= 0) return undefined;
  return {
    id: makeId("app-updated", input.currentVersion),
    weight: 10,
    slot: "home",
    window: { from: formatMomentUtc(input.now), timezone: "utc" },
    audience: LOCAL_AUDIENCE,
    message: {
      title: `You're on bigbud ${input.currentVersion}`,
      body: "Take a quick look at what changed in this update.",
    },
    cta: { label: "See what's new", action: { type: "whatsNew" } },
    effect: { preset: "sparkle", intensity: "low" },
  };
}

type Season = "spring" | "summer" | "autumn" | "winter";

const NORTH_SEASONS: Readonly<Record<number, Season>> = {
  3: "spring",
  6: "summer",
  9: "autumn",
  12: "winter",
};
const OPPOSITE: Readonly<Record<Season, Season>> = {
  spring: "autumn",
  summer: "winter",
  autumn: "spring",
  winter: "summer",
};
const SEASON_COPY: Readonly<Record<Season, { title: string; preset: string }>> = {
  spring: { title: "Spring is here", preset: "sparkle" },
  summer: { title: "Summer is here", preset: "glow" },
  autumn: { title: "Autumn is here", preset: "shimmer" },
  winter: { title: "Winter is here", preset: "snow" },
};

/**
 * The season-start moment for the viewer's current local month, when that
 * month starts a season; its window (local days 1–7) decides visibility.
 */
export function seasonStartMoment(
  now: Date,
  hemisphere: MomentHemisphere | undefined,
): Moment | undefined {
  const month = now.getMonth() + 1;
  const northSeason = NORTH_SEASONS[month];
  if (!hemisphere || !northSeason) return undefined;
  const season = hemisphere === "north" ? northSeason : OPPOSITE[northSeason];
  const prefix = `${now.getFullYear()}-${String(month).padStart(2, "0")}`;
  const copy = SEASON_COPY[season];
  return {
    id: makeId(`season-${season}`, String(now.getFullYear())),
    slot: "home",
    window: { from: `${prefix}-01T00:00:00`, to: `${prefix}-07T23:59:59`, timezone: "local" },
    audience: { ...LOCAL_AUDIENCE, hemisphere },
    message: { title: copy.title, body: "A fresh season for fresh ideas." },
    effect: { preset: copy.preset, intensity: "low" },
  };
}

export interface LocalMomentsInput extends AppUpdateMomentInput {
  /** IANA time zone, e.g. from `Intl.DateTimeFormat().resolvedOptions().timeZone`. */
  readonly timeZone: string | undefined;
}

export function buildLocalMoments(input: LocalMomentsInput): Moment[] {
  return [
    appUpdateMoment(input),
    seasonStartMoment(input.now, hemisphereFromTimeZone(input.timeZone)),
  ].filter((moment): moment is Moment => moment !== undefined);
}

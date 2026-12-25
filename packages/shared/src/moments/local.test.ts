import { describe, expect, it } from "vitest";

import { isMomentEligible } from "./filter";
import {
  appUpdateMoment,
  buildLocalMoments,
  hemisphereFromTimeZone,
  seasonStartMoment,
  viewerHemisphere,
  viewerTimeZone,
} from "./local";
import { checkMomentsFeed } from "./validate";

const now = new Date(2026, 11, 3, 10, 0, 0);

describe("local moments", () => {
  it.each([
    ["Europe/Berlin", "north"],
    ["America/New_York", "north"],
    ["Australia/Sydney", "south"],
    ["America/Argentina/Buenos_Aires", "south"],
    ["Africa/Johannesburg", "south"],
    ["Pacific/Auckland", "south"],
    ["UTC", undefined],
    ["Etc/GMT+3", undefined],
    [undefined, undefined],
  ] as const)("infers the hemisphere of %s", (zone, expected) => {
    expect(hemisphereFromTimeZone(zone)).toBe(expected);
  });

  it("reads the viewer's time zone and hemisphere from Intl", () => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(viewerTimeZone()).toBe(zone);
    expect(viewerHemisphere()).toBe(hemisphereFromTimeZone(zone));
  });

  it("shows an update moment only after the version moves forward", () => {
    const input = { now, currentVersion: "0.5.1-beta.2" };
    expect(appUpdateMoment({ ...input, lastSeenVersion: undefined })).toBeUndefined();
    expect(appUpdateMoment({ ...input, lastSeenVersion: "0.5.1-beta.2" })).toBeUndefined();
    expect(appUpdateMoment({ ...input, lastSeenVersion: "0.6.0" })).toBeUndefined();
    const moment = appUpdateMoment({ ...input, lastSeenVersion: "0.5.0" });
    expect(moment?.id).toBe("app-updated-0-5-1-beta-2");
    expect(moment?.cta?.action).toEqual({ type: "whatsNew" });
    expect(moment && isMomentEligible(moment, { now, platform: "desktop" })).toBe(true);
    expect(moment && isMomentEligible(moment, { now, platform: "mobileWeb" })).toBe(false);
  });

  it("marks the first week of a season, mirrored for the south", () => {
    expect(seasonStartMoment(now, "north")?.id).toBe("season-winter-2026");
    expect(seasonStartMoment(now, "south")?.id).toBe("season-summer-2026");
    expect(seasonStartMoment(now, undefined)).toBeUndefined();
    expect(seasonStartMoment(new Date(2026, 10, 3), "north")).toBeUndefined();
    const winter = seasonStartMoment(now, "north")!;
    const viewer = { platform: "desktop", hemisphere: "north" } as const;
    expect(isMomentEligible(winter, { ...viewer, now })).toBe(true);
    expect(isMomentEligible(winter, { ...viewer, now: new Date(2026, 11, 8, 0, 0, 1) })).toBe(
      false,
    );
  });

  it("builds valid moments", () => {
    const moments = buildLocalMoments({
      now,
      timeZone: "Europe/Berlin",
      currentVersion: "0.5.1",
      lastSeenVersion: "0.5.0",
    });
    expect(moments.map((moment) => moment.id)).toEqual(["app-updated-0-5-1", "season-winter-2026"]);
    const feed = { schemaVersion: 1, generatedAt: "2026-12-03T00:00:00Z", moments, retiredIds: [] };
    expect(checkMomentsFeed(feed)).toEqual([]);
  });
});

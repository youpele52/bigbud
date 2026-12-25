import { describe, expect, it } from "vitest";

import { filterEligibleMoments, isMomentEligible, type MomentFilterContext } from "./filter";
import { testMoment } from "./moments.test.helpers";

const context: MomentFilterContext = {
  now: new Date(Date.UTC(2027, 0, 3, 12)),
  platform: "desktop",
  channel: "stable",
  version: "0.5.0",
  locale: "en-GB",
  hemisphere: "north",
};

describe("moment filter", () => {
  it("keeps moments whose window contains now", () => {
    const pool = [
      testMoment("live"),
      testMoment("later", { window: { from: "2027-01-04T00:00:00Z", timezone: "utc" } }),
      testMoment("ended", {
        window: { from: "2026-12-01T00:00:00Z", to: "2027-01-02T00:00:00Z", timezone: "utc" },
      }),
      testMoment("open", { window: { from: "2026-01-01T00:00:00Z", timezone: "utc" } }),
    ];
    expect(filterEligibleMoments(pool, context).map((moment) => moment.id)).toEqual([
      "live",
      "open",
    ]);
  });

  it("compares floating local windows with the local clock, not UTC", () => {
    const local = testMoment("new-year", {
      window: { from: "2027-01-01T00:00:00", to: "2027-01-01T23:59:59", timezone: "local" },
    });
    expect(isMomentEligible(local, { ...context, now: new Date(2027, 0, 1, 0, 30) })).toBe(true);
    expect(isMomentEligible(local, { ...context, now: new Date(2026, 11, 31, 23, 30) })).toBe(
      false,
    );
  });

  it("matches platform, channel, locale prefix and hemisphere", () => {
    const audience = {
      platforms: ["desktop"],
      channels: ["stable"],
      locales: ["en"],
      hemisphere: "north",
    } as const;
    expect(isMomentEligible(testMoment("m", { audience }), context)).toBe(true);
    for (const variant of [
      { ...audience, platforms: ["mobileWeb"] as const },
      { ...audience, channels: ["nightly"] },
      { ...audience, locales: ["e", "en-US"] },
      { ...audience, hemisphere: "south" as const },
    ]) {
      expect(isMomentEligible(testMoment("m", { audience: variant }), context)).toBe(false);
    }
    expect(
      isMomentEligible(testMoment("m", { audience }), { ...context, hemisphere: undefined }),
    ).toBe(false);
  });

  it.each([
    ["0.5.0-beta.10", true],
    ["0.5.0-beta.1", false],
    ["0.5.0", true],
    ["0.5.0+build.1", true],
    ["0.5.1", false],
    [undefined, false],
    ["not-a-version", false],
  ] as const)("applies version bounds to %s", (version, expected) => {
    const moment = testMoment("m", {
      audience: { minVersion: "0.5.0-beta.2", maxVersion: "0.5.0" },
    });
    expect(isMomentEligible(moment, { ...context, version })).toBe(expected);
  });
});

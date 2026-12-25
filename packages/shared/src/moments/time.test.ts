import { describe, expect, it } from "vitest";

import { compareMomentSemver, parseMomentSemver } from "./semver";
import {
  floatingMs,
  formatMomentLocal,
  formatMomentUtc,
  momentWindowContains,
  MOMENT_MAX_TIMER_DELAY_MS,
  momentWindowRemainingMs,
  momentWindowTimerDelayMs,
  parseMomentLocal,
  parseMomentUtc,
} from "./time";

describe("moment time formats", () => {
  it("parses the fixed UTC and floating local formats", () => {
    expect(parseMomentUtc("2027-01-01T00:00:00Z")).toBe(Date.UTC(2027, 0, 1));
    expect(parseMomentLocal("2027-01-02T23:59:59")).toBe(Date.UTC(2027, 0, 2, 23, 59, 59));
    expect(parseMomentLocal("2028-02-29T00:00:00")).toBeDefined();
  });

  it.each([
    "2027-01-01T00:00:00",
    "2027-01-01T00:00:00+01:00",
    "2027-01-01T00:00:00.5Z",
    "+2027-01-01T00:00:00Z",
    "2027-1-01T00:00:00Z",
    "2027-01-01 00:00:00Z",
    "2027-01-01T00:00:60Z",
  ])("rejects UTC value %s", (value) => {
    expect(parseMomentUtc(value)).toBeUndefined();
  });

  it("rejects impossible local dates", () => {
    expect(parseMomentLocal("2027-01-01T00:00:00Z")).toBeUndefined();
    expect(parseMomentLocal("2027-02-30T00:00:00")).toBeUndefined();
    expect(parseMomentLocal("2027-01-01T24:00:00")).toBeUndefined();
  });

  it("formats UTC and local wall-clock times", () => {
    expect(formatMomentUtc(new Date(Date.UTC(2027, 0, 1, 0, 2, 3, 456)))).toBe(
      "2027-01-01T00:02:03Z",
    );
    expect(formatMomentLocal(new Date(2027, 0, 1, 9, 30, 0))).toBe("2027-01-01T09:30:00");
  });

  it("compares local windows against the viewer's wall clock, ends inclusive", () => {
    const window = {
      from: "2027-01-01T00:00:00",
      to: "2027-01-01T23:59:59",
      timezone: "local",
    } as const;
    expect(momentWindowContains(window, new Date(2027, 0, 1, 0, 0, 0))).toBe(true);
    expect(momentWindowContains(window, new Date(2027, 0, 1, 23, 59, 59))).toBe(true);
    expect(momentWindowContains(window, new Date(2026, 11, 31, 23, 59, 59))).toBe(false);
    expect(floatingMs(new Date(2027, 0, 1))).toBe(Date.UTC(2027, 0, 1));
  });

  it("compares UTC windows against the instant and keeps open-ended windows live", () => {
    const window = { from: "2027-01-01T00:00:00Z", timezone: "utc" } as const;
    expect(momentWindowContains(window, new Date(Date.UTC(2099, 0, 1)))).toBe(true);
    expect(momentWindowContains(window, new Date(Date.UTC(2026, 11, 31, 23, 59, 59)))).toBe(false);
  });
});

describe("moment semver", () => {
  const order = ["0.5.0-alpha", "0.5.0-beta.2", "0.5.0-beta.10", "0.5.0-rc.1", "0.5.0", "0.5.1"];

  it("orders versions by SemVer precedence and ignores build metadata", () => {
    const parsed = order.map((value) => parseMomentSemver(value)!);
    for (let index = 1; index < parsed.length; index += 1) {
      expect(compareMomentSemver(parsed[index - 1]!, parsed[index]!)).toBeLessThan(0);
    }
    expect(compareMomentSemver(parseMomentSemver("1.0.0+a")!, parseMomentSemver("1.0.0")!)).toBe(0);
  });

  it.each(["v1.0.0", "1.0", "01.0.0", "1.0.0-01", "1.0.0-", "18446744073709551616.0.0"])(
    "rejects %s",
    (value) => {
      expect(parseMomentSemver(value)).toBeUndefined();
    },
  );
});

describe("momentWindowRemainingMs", () => {
  it("counts down to just past the inclusive end, in each time zone mode", () => {
    const utc = {
      from: "2027-01-01T00:00:00Z",
      to: "2027-01-01T00:00:10Z",
      timezone: "utc",
    } as const;
    const at = new Date(Date.UTC(2027, 0, 1, 0, 0, 5));
    expect(momentWindowRemainingMs(utc, at)).toBe(5001);
    expect(momentWindowContains(utc, new Date(at.getTime() + 5000))).toBe(true);
    expect(momentWindowContains(utc, new Date(at.getTime() + 5001))).toBe(false);
    expect(momentWindowRemainingMs(utc, new Date(Date.UTC(2027, 0, 2)))).toBe(0);
    const local = {
      from: "2027-01-01T00:00:00",
      to: "2027-01-01T00:00:10",
      timezone: "local",
    } as const;
    expect(momentWindowRemainingMs(local, new Date(2027, 0, 1, 0, 0, 5))).toBe(6000);
    expect(momentWindowRemainingMs({ from: "2027-01-01T00:00:00Z", timezone: "utc" }, at)).toBe(
      undefined,
    );
  });
});

describe("momentWindowTimerDelayMs", () => {
  it("caps long waits at the setTimeout maximum and skips open ends", () => {
    const now = new Date(Date.UTC(2027, 0, 1));
    const window = { from: "2027-01-01T00:00:00Z", timezone: "utc" } as const;
    expect(momentWindowTimerDelayMs({ ...window, to: "2027-01-01T00:00:01Z" }, now)).toBe(1001);
    expect(momentWindowTimerDelayMs({ ...window, to: "2027-12-31T00:00:00Z" }, now)).toBe(
      MOMENT_MAX_TIMER_DELAY_MS,
    );
    expect(momentWindowTimerDelayMs(window, now)).toBeUndefined();
  });
});

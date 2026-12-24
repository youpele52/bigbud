import { afterEach, expect, it, vi } from "vitest";
import { formatClock, resolveHour12 } from "./clock";

const date = new Date(2026, 0, 1, 20, 5, 6);
const Native = Intl.DateTimeFormat;
afterEach(() => vi.restoreAllMocks());

it.each(["time", "minutes", "weekday", "date-time", "short-date-time", "long-date-time"] as const)(
  "updates %s across clock preferences without changing the instant",
  (style) => {
    vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (_, options) {
      return new Native("en-US", options);
    });
    expect(formatClock(date, "24-hour", style)).toContain("20:05");
    expect(formatClock(date.toISOString(), "12-hour", style)).toMatch(/8:05(:06)?\sPM/);
    expect(formatClock(date.getTime(), "locale", style)).toBe(formatClock(date, "12-hour", style));
  },
);

it("uses the system cycle and falls back to 12-hour time if it cannot be detected", () => {
  const probe = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions");
  for (const [hourCycle, expected] of [
    ["h11", true],
    ["h12", true],
    ["h23", false],
    ["h24", false],
    [undefined, true],
  ] as const) {
    probe.mockReturnValue({ hourCycle } as Intl.ResolvedDateTimeFormatOptions);
    expect(resolveHour12("locale")).toBe(expected);
  }
  probe.mockImplementation(() => {
    throw new Error("Unavailable");
  });
  expect(resolveHour12("locale")).toBe(true);
  expect(formatClock(date, "locale", "time")).toBe(formatClock(date, "12-hour", "time"));
  expect(resolveHour12("24-hour")).toBe(false);
});

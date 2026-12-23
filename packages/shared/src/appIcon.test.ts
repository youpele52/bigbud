import { expect, it } from "vitest";
import { activeIcon, iconPreference } from "./appIcon";
it("defaults by environment and rejects invalid stored icon names", () => {
  expect(iconPreference(undefined, false)).toEqual({ icon: "classic", seasonal: false });
  expect(iconPreference({ icon: "constructor", seasonal: 1 }, true)).toEqual({
    icon: "midnight",
    seasonal: false,
  });
});
it("overrides only December 1 through 26, local time, without changing the saved choice", () => {
  const pref = iconPreference({ icon: "gift", seasonal: true }, false);
  expect(activeIcon(pref, new Date(2026, 10, 30, 23, 59))).toBe("gift");
  expect(activeIcon(pref, new Date(2026, 11, 1))).toBe("santa");
  expect(activeIcon(pref, new Date(2026, 11, 26, 23, 59))).toBe("santa");
  expect(activeIcon(pref, new Date(2026, 11, 27))).toBe("gift");
  expect(activeIcon({ ...pref, seasonal: false }, new Date(2026, 11, 3))).toBe("gift");
});

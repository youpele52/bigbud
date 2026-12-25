import { expect, it } from "vitest";
import { activeIcon, iconPreference, isCustomIcon } from "./appIcon";
it("defaults by environment and rejects invalid stored icon names", () => {
  expect(iconPreference(undefined, false)).toEqual({
    icon: "classic",
    seasonal: false,
    isDefault: true,
  });
  expect(iconPreference({ icon: "constructor", seasonal: 1 }, true)).toEqual({
    icon: "midnight",
    seasonal: false,
    isDefault: true,
  });
  expect(iconPreference({ icon: "classic", seasonal: false }, false)).toEqual({
    icon: "classic",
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
it("shows Gift wrapped as the released default through January 2, local time", () => {
  const released = iconPreference(null, false);
  expect(activeIcon(released, new Date(2026, 11, 25))).toBe("gift");
  expect(activeIcon(released, new Date(2027, 0, 2, 23, 59))).toBe("gift");
  expect(activeIcon(released, new Date(2027, 0, 3))).toBe("classic");
  // A reset keeps the default (and its promotion); an explicit Classic choice does not get it.
  expect(activeIcon(iconPreference(released, false), new Date(2026, 11, 25))).toBe("gift");
  const chosen = iconPreference({ icon: "classic", seasonal: false }, false);
  expect(activeIcon(chosen, new Date(2026, 11, 25))).toBe("classic");
  expect(activeIcon(iconPreference(null, true), new Date(2026, 11, 25))).toBe("midnight");
});
it("treats any choice or Seasonal as custom, and the untouched default as not", () => {
  expect(isCustomIcon(iconPreference(null, false))).toBe(false);
  expect(isCustomIcon(iconPreference({ icon: "classic", seasonal: false }, false))).toBe(true);
  expect(isCustomIcon({ ...iconPreference(null, false), seasonal: true })).toBe(true);
});

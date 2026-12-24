import { describe, expect, it } from "vitest";

import { SETTINGS_NAV_ITEMS } from "./SettingsSidebarNav.items";
import { getSettingsSearchResults } from "./SettingsSearch.logic";

const maintenancePath = "/settings/maintenance";

describe("Maintenance settings navigation", () => {
  it("appears as a desktop-only Settings section", () => {
    expect(SETTINGS_NAV_ITEMS).toContainEqual(
      expect.objectContaining({
        label: "Maintenance",
        to: maintenancePath,
        desktopOnly: true,
        desktopCapability: "maintenance",
      }),
    );
  });

  it.each(["maintenance", "automatic checks", "programs", "update fails", "repair status"])(
    "is reachable by searching %s",
    (query) => {
      expect(getSettingsSearchResults(query, true, true)).toContainEqual(
        expect.objectContaining({
          to: maintenancePath,
          desktopOnly: true,
          desktopCapability: "maintenance",
          ...(query === "repair status" ? { hash: "maintenance-repairs" } : {}),
        }),
      );
    },
  );
});

describe("Maintenance search availability", () => {
  it("depends on the main-window maintenance bridge, not voice support", () => {
    expect(getSettingsSearchResults("maintenance", false, true)).toContainEqual(
      expect.objectContaining({ to: maintenancePath }),
    );
    expect(getSettingsSearchResults("maintenance", false, false)).toEqual([]);
  });
});

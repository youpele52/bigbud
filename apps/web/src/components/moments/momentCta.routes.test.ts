import { describe, expect, it } from "vitest";

import { SETTINGS_NAV_ITEMS } from "../settings/SettingsSidebarNav.items";
import { isSettingsSectionPath } from "./momentCta.routes";

describe("isSettingsSectionPath", () => {
  it("accepts every settings section in the sidebar", () => {
    for (const item of SETTINGS_NAV_ITEMS) expect(isSettingsSectionPath(item.to)).toBe(true);
  });

  it("rejects well-formed settings routes the app does not have", () => {
    expect(isSettingsSectionPath("/settings/appearance")).toBe(true);
    expect(isSettingsSectionPath("/settings/nope")).toBe(false);
    expect(isSettingsSectionPath("/settings/appearance/extra")).toBe(false);
    expect(isSettingsSectionPath("/settings")).toBe(false);
  });
});

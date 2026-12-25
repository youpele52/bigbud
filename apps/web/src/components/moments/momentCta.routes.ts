/** The desktop app's settings section routes, which a moment `settings` CTA may open. */
import { SETTINGS_NAV_ITEMS, type SettingsSectionPath } from "../settings/SettingsSidebarNav.items";

const SETTINGS_SECTION_PATHS: ReadonlySet<string> = new Set(
  SETTINGS_NAV_ITEMS.map((item) => item.to),
);

export function isSettingsSectionPath(route: string): route is SettingsSectionPath {
  return SETTINGS_SECTION_PATHS.has(route);
}

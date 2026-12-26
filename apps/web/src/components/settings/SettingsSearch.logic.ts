import { SETTINGS_SEARCH_ITEMS } from "./SettingsSidebarNav.items";

export function normalizeSettingsSearchQuery(value: string) {
  return value.trim().toLowerCase();
}

export function matchesSettingsSearchTerms(query: string, terms: ReadonlyArray<string>) {
  const normalizedQuery = normalizeSettingsSearchQuery(query);
  if (!normalizedQuery) return true;

  const searchableText = terms.join(" ").toLowerCase();
  return normalizedQuery.split(/\s+/).every((term) => searchableText.includes(term));
}

export function getSettingsSearchResults(
  query: string,
  includeDesktopOnly = false,
  includeMaintenance = includeDesktopOnly,
  includeFloatingAssistant = includeDesktopOnly,
  includeCaller = includeFloatingAssistant,
  includeMac = false,
) {
  if (!normalizeSettingsSearchQuery(query)) return [];

  const capabilities = {
    maintenance: includeMaintenance,
    floatingAssistant: includeFloatingAssistant,
    caller: includeCaller,
  };
  return SETTINGS_SEARCH_ITEMS.filter(
    (item) =>
      (!item.macOnly || includeMac) &&
      (!item.desktopOnly ||
        (item.desktopCapability ? capabilities[item.desktopCapability] : includeDesktopOnly)) &&
      matchesSettingsSearchTerms(query, [item.label, item.section, ...(item.keywords ?? [])]),
  );
}

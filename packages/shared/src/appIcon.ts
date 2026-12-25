export const appIcons = {
  classic: "Classic",
  midnight: "Midnight",
  santa: "Santa bud",
  silent: "Silent night",
  peppermint: "Peppermint",
  gift: "Gift wrapped",
  chrome: "Chrome",
  snowy: "Snowy",
} as const;
export type AppIcon = keyof typeof appIcons;
export interface IconPreference {
  icon: AppIcon;
  seasonal: boolean;
  /** No icon chosen on this device: the default, which a release promotion may replace. */
  isDefault?: true;
}
/**
 * Released builds show this icon instead of Classic while nobody has chosen an icon, through the
 * end of `until` (local time). An explicit choice, including Classic, always wins.
 */
export const DEFAULT_ICON_PROMOTION = {
  icon: "gift",
  until: { year: 2027, month: 1, day: 2 },
} as const satisfies { icon: AppIcon; until: { year: number; month: number; day: number } };
export function iconPreference(value: unknown, development: boolean): IconPreference {
  const fallback = development ? "midnight" : "classic";
  if (!value || typeof value !== "object")
    return { icon: fallback, seasonal: false, isDefault: true };
  const { icon, seasonal, isDefault } = value as Partial<IconPreference>;
  const valid = typeof icon === "string" && Object.hasOwn(appIcons, icon);
  return {
    icon: valid ? icon : fallback,
    seasonal: seasonal === true,
    ...(isDefault === true || !valid ? { isDefault: true as const } : {}),
  };
}
/**
 * The user changed the icon on this device (a chosen icon or Seasonal on); reset undoes it.
 * Deliberately true even when the chosen icon looks like the default: a choice is kept past any
 * limited-time default, while the default follows it.
 */
export function isCustomIcon(pref: IconPreference): boolean {
  return pref.seasonal || pref.isDefault !== true;
}
export function defaultIconPromotionActive(pref: IconPreference, date = new Date()) {
  const { year, month, day } = DEFAULT_ICON_PROMOTION.until;
  return (
    pref.isDefault === true &&
    pref.icon === "classic" &&
    date.getTime() < new Date(year, month - 1, day + 1).getTime()
  );
}
export function seasonalIconActive(pref: IconPreference, date = new Date()) {
  return pref.seasonal && date.getMonth() === 11 && date.getDate() <= 26;
}
export function activeIcon(pref: IconPreference, date = new Date()): AppIcon {
  if (seasonalIconActive(pref, date)) return "santa";
  return defaultIconPromotionActive(pref, date) ? DEFAULT_ICON_PROMOTION.icon : pref.icon;
}

export function appIconAsset(icon: AppIcon): string {
  if (icon === "classic") return "prod/bigbud-universal-1024.png";
  if (icon === "midnight") return "dev/blueprint-universal-1024.png";
  return `app-icons/${icon}.png`;
}

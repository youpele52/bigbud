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
}
export function iconPreference(value: unknown, development: boolean): IconPreference {
  const fallback = development ? "midnight" : "classic";
  if (!value || typeof value !== "object") return { icon: fallback, seasonal: false };
  const { icon, seasonal } = value as Partial<IconPreference>;
  return {
    icon: typeof icon === "string" && Object.hasOwn(appIcons, icon) ? icon : fallback,
    seasonal: seasonal === true,
  };
}
export function seasonalIconActive(pref: IconPreference, date = new Date()) {
  return pref.seasonal && date.getMonth() === 11 && date.getDate() <= 26;
}
export function activeIcon(pref: IconPreference, date = new Date()): AppIcon {
  return seasonalIconActive(pref, date) ? "santa" : pref.icon;
}

export function appIconAsset(icon: AppIcon): string {
  if (icon === "classic") return "prod/bigbud-universal-1024.png";
  if (icon === "midnight") return "dev/blueprint-universal-1024.png";
  return `app-icons/${icon}.png`;
}

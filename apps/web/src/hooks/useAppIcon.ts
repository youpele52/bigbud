import { useSyncExternalStore } from "react";
import {
  activeIcon,
  iconPreference,
  seasonalIconActive,
  type AppIcon,
  type IconPreference,
} from "@bigbud/shared/appIcon";
import classic from "../../../../assets/prod/bigbud-universal-1024.png";
import midnight from "../../../../assets/dev/blueprint-universal-1024.png";
import santa from "../../../../assets/app-icons/santa.png";
import silent from "../../../../assets/app-icons/silent.png";
import peppermint from "../../../../assets/app-icons/peppermint.png";
import chrome from "../../../../assets/app-icons/chrome.png";
import snowy from "../../../../assets/app-icons/snowy.png";
import gift from "../../../../assets/app-icons/gift.png";

export const iconUrls: Record<AppIcon, string> = {
  classic,
  midnight,
  santa,
  silent,
  peppermint,
  gift,
  chrome,
  snowy,
};
const key = "bigbud:app-icon:v1";
export const defaultIcon = iconPreference(null, import.meta.env.DEV);
function snapshot(preference: IconPreference, error = false) {
  return {
    preference,
    error,
    icon: activeIcon(preference),
    url: iconUrls[activeIcon(preference)],
    seasonal: seasonalIconActive(preference),
  };
}
let current = snapshot(defaultIcon);
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function read() {
  return current;
}
export function useAppIcon() {
  return useSyncExternalStore(subscribe, read, read);
}
function update(preference: IconPreference, error = false) {
  current = snapshot(preference, error);
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (link) {
    link.removeAttribute("sizes");
    link.href = current.url;
  }
  for (const listener of listeners) listener();
}
function receive(value: unknown) {
  update(iconPreference(value, import.meta.env.DEV));
}
function loadLocal() {
  try {
    receive(JSON.parse(localStorage.getItem(key) ?? "null"));
  } catch {
    receive(null);
  }
}
export async function saveIcon(preference: IconPreference): Promise<boolean> {
  const bridge = window.desktopBridge;
  try {
    if (bridge?.setAppIcon) {
      if (!(await bridge.setAppIcon(preference))) throw new Error("App icon change denied");
    } else {
      localStorage.setItem(key, JSON.stringify(preference));
      update(preference);
    }
    return true;
  } catch {
    update(current.preference, true);
    return false;
  }
}
export function startAppIcon() {
  const bridge = window.desktopBridge;
  if (bridge?.getAppIcon) {
    try {
      bridge.onAppIcon?.(receive);
      receive(bridge.getAppIcon());
    } catch {
      // A stale or disconnected preload must not block the first React render.
      update(defaultIcon);
    }
  } else {
    loadLocal();
    window.addEventListener("storage", (event) => {
      if (!event.key || event.key === key) loadLocal();
    });
  }
  const refresh = () => {
    // Seasonal and default-promotion icons change with the date, not with the saved choice.
    if (current.icon !== activeIcon(current.preference)) update(current.preference, current.error);
  };
  window.setInterval(refresh, 60000);
  document.addEventListener("visibilitychange", refresh);
}

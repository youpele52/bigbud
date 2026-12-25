/**
 * Per-client moment state on desktop web: last shown (`localStorage`), the app
 * version last seen by the update trigger, and the viewer's filter context.
 */
import { createMomentHistory, type MomentHistory } from "@bigbud/shared/moments/history";
import type { MomentFilterContext } from "@bigbud/shared/moments/filter";
import { buildLocalMoments, viewerHemisphere, viewerTimeZone } from "@bigbud/shared/moments/local";

import { APP_STAGE_LABEL, APP_VERSION } from "../../config/branding/branding.config";

export const MOMENTS_LAST_SEEN_VERSION_KEY = "bigbud:moments:lastSeenVersion";

const memoryStorage = new Map<string, string>();
const fallbackStorage = {
  getItem: (key: string) => memoryStorage.get(key) ?? null,
  setItem: (key: string, value: string) => void memoryStorage.set(key, value),
};

function storage(): Pick<Storage, "getItem" | "setItem"> {
  try {
    return typeof localStorage === "undefined" ? fallbackStorage : localStorage;
  } catch {
    return fallbackStorage;
  }
}

export function desktopMomentHistory(): MomentHistory {
  return createMomentHistory(storage());
}

/** `stable` for releases, otherwise the prerelease channel (`beta`, `nightly`, `preview`) or `dev`. */
export const APP_MOMENT_CHANNEL = (APP_STAGE_LABEL ?? "stable").toLowerCase();

export function desktopFilterContext(now: Date): MomentFilterContext {
  return {
    now,
    platform: "desktop",
    channel: APP_MOMENT_CHANNEL,
    version: APP_VERSION,
    locale: typeof navigator === "undefined" ? undefined : navigator.language,
    hemisphere: viewerHemisphere(),
  };
}

function readLastSeenVersion(): string | undefined {
  try {
    return storage().getItem(MOMENTS_LAST_SEEN_VERSION_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Local triggers for this eligible new chat (app update, season start). */
export function readLocalMoments(now: Date, currentVersion: string = APP_VERSION) {
  return buildLocalMoments({
    now,
    currentVersion,
    lastSeenVersion: readLastSeenVersion(),
    timeZone: viewerTimeZone(),
  });
}

/** The first eligible new chat after an update has had its chance; later ones show no update moment. */
export function recordMomentVersionSeen(currentVersion: string = APP_VERSION): void {
  try {
    storage().setItem(MOMENTS_LAST_SEEN_VERSION_KEY, currentVersion);
  } catch {
    // Storage failures only cost the update trigger.
  }
}

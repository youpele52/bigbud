import { create } from "zustand";

import { SETTINGS_NAV_ITEMS, type SettingsSectionPath } from "./SettingsSidebarNav.items";

/**
 * Remembers where the user was in Settings (the pages visited, in order, and each page's scroll
 * position) so reopening Settings returns there and the back/forward buttons can retrace it. In memory only: an app restart opens General again.
 */
const DEFAULT_SETTINGS_PATH: SettingsSectionPath = "/settings/general";

const MAX_VISITS = 50;

interface SettingsVisits {
  readonly visits: readonly SettingsSectionPath[];
  /** Position of the current page in `visits`, or -1 before the first visit. */
  readonly index: number;
}

const NO_VISITS: SettingsVisits = { visits: [], index: -1 };

export const useSettingsVisits = create<SettingsVisits>(() => NO_VISITS);

/** Where a back/forward click is heading, until that page reports its visit. */
let pendingIndex: number | null = null;

const scrollByPath = new Map<SettingsSectionPath, number>();

function isSettingsSectionPath(value: unknown): value is SettingsSectionPath {
  return SETTINGS_NAV_ITEMS.some((item) => item.to === value);
}

/** The last Settings page visited in this session, or General. */
export function readLastSettingsPath(): SettingsSectionPath {
  const { visits, index } = useSettingsVisits.getState();
  return visits[index] ?? DEFAULT_SETTINGS_PATH;
}

/** Records a visit. Opening a page after going back drops the pages that were ahead. */
export function rememberSettingsPath(path: string): void {
  if (!isSettingsSectionPath(path)) return;
  const { visits, index } = useSettingsVisits.getState();
  const target = pendingIndex;
  pendingIndex = null;
  if (target !== null && visits[target] === path) {
    useSettingsVisits.setState({ index: target });
    return;
  }
  if (visits[index] === path) return;
  const next = [...visits.slice(0, index + 1), path].slice(-MAX_VISITS);
  useSettingsVisits.setState({ visits: next, index: next.length - 1 });
}

/**
 * The page one step back (-1) or forward (1), for the caller to open. The position only moves once
 * that page reports its visit, so a cancelled navigation or a fast double click cannot skew it.
 */
export function stepSettingsVisit(step: -1 | 1): SettingsSectionPath | undefined {
  const { visits, index } = useSettingsVisits.getState();
  const path = visits[index + step];
  if (path) pendingIndex = index + step;
  return path;
}

/** The scroll offset saved for a Settings page in this session, or 0. */
export function readSettingsScroll(path: string): number {
  return isSettingsSectionPath(path) ? (scrollByPath.get(path) ?? 0) : 0;
}

export function rememberSettingsScroll(path: string, top: number): void {
  if (isSettingsSectionPath(path)) scrollByPath.set(path, Math.max(0, Math.round(top)));
}

/** Test helper: forget everything remembered in this session. */
export function resetSettingsLastLocation(): void {
  pendingIndex = null;
  useSettingsVisits.setState(NO_VISITS);
  scrollByPath.clear();
}

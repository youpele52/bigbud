import type { PersistStorage } from "zustand/middleware";

import { isBoundBackendWindow } from "../rpc/backendScope.state";

/**
 * Calm start: every app launch begins with a tidy sidebar and closed terminal drawers.
 *
 * A launch is one desktop app process. The Electron main process creates one launch id at
 * startup (`desktopBridge.getLaunchId`); reloads, a macOS dock reopen and extra windows in the
 * same process share it, and a restart gets a new one. Each persisted store calms a storage
 * key the first time it reads it under a launch id that key has not been calmed for, records
 * that id in a sibling marker key, and writes the calm state back. Later reads in the same
 * launch then see the calm state plus the user's own changes.
 *
 * Only the main window calms. Floating (mascot, compact chat) and backend-bound windows share
 * the main window's keys or open mid-launch, so they never calm or write calm state.
 */

export const CALM_STARTUP_MARKER_KEY_PREFIX = "bigbud:calm-startup:v1:";
/** Browser fallback without a desktop bridge: one launch per tab, kept across reloads. */
export const BROWSER_LAUNCH_ID_KEY = "bigbud:calm-startup:browser-launch-id";

type KeyValueStorage = Pick<Storage, "getItem" | "setItem">;

export interface CalmLaunchEnvironment {
  readonly windowRole: string;
  readonly boundBackend: boolean;
  /** `undefined` when there is no desktop bridge (browser or web dev server). */
  readonly desktopLaunchId: string | null | undefined;
  readonly sessionStorage: KeyValueStorage | undefined;
  readonly randomId: () => string;
}

/** The launch id this window calms under, or `null` when it must never calm. */
export function resolveCalmLaunchId(env: CalmLaunchEnvironment): string | null {
  if (env.windowRole !== "main" || env.boundBackend) return null;
  if (env.desktopLaunchId !== undefined) return env.desktopLaunchId || null;
  if (!env.sessionStorage) return null;
  try {
    const existing = env.sessionStorage.getItem(BROWSER_LAUNCH_ID_KEY);
    if (existing) return existing;
    const launchId = env.randomId();
    env.sessionStorage.setItem(BROWSER_LAUNCH_ID_KEY, launchId);
    return launchId;
  } catch {
    // Without a stable per-tab id every reload would look like a launch; never calm instead.
    return null;
  }
}

function readCalmLaunchEnvironment(): CalmLaunchEnvironment | null {
  if (typeof window === "undefined") return null;
  const bridge = window.desktopBridge;
  let sessionStorage: KeyValueStorage | undefined;
  try {
    sessionStorage = window.sessionStorage;
  } catch {
    sessionStorage = undefined;
  }
  return {
    windowRole: bridge?.getWindowRole?.() ?? "main",
    boundBackend: isBoundBackendWindow(),
    desktopLaunchId: bridge?.getLaunchId ? bridge.getLaunchId() : undefined,
    sessionStorage,
    randomId: () => crypto.randomUUID(),
  };
}

let calmLaunchId: string | null | undefined;
let calmLaunchIdOverride: string | null | undefined;
let detectInTests = false;

/** Resolved once per renderer process. */
export function currentCalmLaunchId(): string | null {
  if (calmLaunchIdOverride !== undefined) return calmLaunchIdOverride;
  // Test runs share one renderer's storage across files; tests opt in explicitly instead.
  if (import.meta.env.MODE === "test" && !detectInTests) return null;
  if (calmLaunchId === undefined) {
    const env = readCalmLaunchEnvironment();
    calmLaunchId = env ? resolveCalmLaunchId(env) : null;
  }
  return calmLaunchId;
}

/**
 * Whether this read of the physical `storageKey` should be calmed. True at most once per key
 * per launch; `null` (inert storage) and windows that never calm return false.
 */
export function claimCalmStartup(storageKey: string | null): boolean {
  const launchId = currentCalmLaunchId();
  if (launchId === null || storageKey === null) return false;
  try {
    const markerKey = `${CALM_STARTUP_MARKER_KEY_PREFIX}${storageKey}`;
    if (window.localStorage.getItem(markerKey) === launchId) return false;
    window.localStorage.setItem(markerKey, launchId);
    return true;
  } catch {
    // Without a marker every reload would calm again; keep the saved state instead.
    return false;
  }
}

/** Wraps a zustand persist storage so the first read of each key in a launch is calmed and
 * written back. Place it inside any write-skipping layer. */
export function withCalmStartupStorage<S>(
  storage: PersistStorage<S> | undefined,
  resolveStorageKey: (name: string) => string | null,
  calm: (state: S) => S,
): PersistStorage<S> | undefined {
  if (!storage) return storage;
  const calmValue = (name: string, value: Awaited<ReturnType<PersistStorage<S>["getItem"]>>) => {
    if (!value || !claimCalmStartup(resolveStorageKey(name))) return value;
    const calmed = { ...value, state: calm(value.state) };
    try {
      void storage.setItem(name, calmed);
    } catch {
      // The calm state still applies to this launch when it cannot be written back.
    }
    return calmed;
  };
  return {
    getItem: (name) => {
      const value = storage.getItem(name);
      return value instanceof Promise
        ? value.then((resolved) => calmValue(name, resolved))
        : calmValue(name, value);
    },
    setItem: (name, value) => storage.setItem(name, value),
    removeItem: (name) => storage.removeItem(name),
  };
}

/** Pins this renderer's launch id (`null` never calms; `undefined` restores detection). */
export function __setCalmLaunchIdForTests(launchId: string | null | undefined): void {
  calmLaunchIdOverride = launchId;
  calmLaunchId = undefined;
  detectInTests = false;
}

/** Resolves the launch id from the stubbed window, as a real renderer would. */
export function __detectCalmLaunchIdForTests(): void {
  calmLaunchIdOverride = undefined;
  calmLaunchId = undefined;
  detectInTests = true;
}

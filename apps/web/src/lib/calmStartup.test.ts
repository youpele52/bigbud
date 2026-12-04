import { afterEach, describe, expect, it, vi } from "vitest";
import type { PersistStorage, StorageValue } from "zustand/middleware";

import {
  BROWSER_LAUNCH_ID_KEY,
  CALM_STARTUP_MARKER_KEY_PREFIX,
  __setCalmLaunchIdForTests,
  claimCalmStartup,
  currentCalmLaunchId,
  resolveCalmLaunchId,
  type CalmLaunchEnvironment,
  withCalmStartupStorage,
} from "./calmStartup";

function createStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

function installLocalStorage() {
  const storage = createStorage();
  vi.stubGlobal("window", { localStorage: storage });
  return storage.values;
}

const mainWindow = (overrides: Partial<CalmLaunchEnvironment> = {}): CalmLaunchEnvironment => ({
  windowRole: "main",
  boundBackend: false,
  desktopLaunchId: "desktop-launch-1",
  sessionStorage: undefined,
  randomId: () => "random-id",
  ...overrides,
});

afterEach(() => {
  vi.unstubAllGlobals();
  __setCalmLaunchIdForTests(undefined);
});

describe("calm startup launch id", () => {
  it("uses the desktop app process launch id in the main window", () => {
    expect(resolveCalmLaunchId(mainWindow())).toBe("desktop-launch-1");
  });

  it.each(["mascot", "compact-chat", "remote-backend"])("never calms a %s window", (role) => {
    expect(resolveCalmLaunchId(mainWindow({ windowRole: role }))).toBeNull();
  });

  it("never calms a backend-bound window or when the desktop id is unavailable", () => {
    expect(resolveCalmLaunchId(mainWindow({ boundBackend: true }))).toBeNull();
    expect(resolveCalmLaunchId(mainWindow({ desktopLaunchId: null }))).toBeNull();
  });

  it("falls back to one launch per browser tab that survives reloads", () => {
    const session = createStorage();
    const browser = mainWindow({ desktopLaunchId: undefined, sessionStorage: session });
    expect(resolveCalmLaunchId(browser)).toBe("random-id");
    expect(session.values.get(BROWSER_LAUNCH_ID_KEY)).toBe("random-id");
    expect(resolveCalmLaunchId({ ...browser, randomId: () => "after-reload" })).toBe("random-id");
    expect(resolveCalmLaunchId({ ...browser, sessionStorage: undefined })).toBeNull();
  });

  it("is off in tests unless a test opts in", () => {
    expect(currentCalmLaunchId()).toBeNull();
    __setCalmLaunchIdForTests("launch-1");
    expect(currentCalmLaunchId()).toBe("launch-1");
  });
});

describe("calm startup claims", () => {
  it("calms each key once per launch id and again for a new launch", () => {
    const values = installLocalStorage();
    __setCalmLaunchIdForTests("launch-1");
    expect(claimCalmStartup("bigbud:ui-state:v1")).toBe(true);
    expect(values.get(`${CALM_STARTUP_MARKER_KEY_PREFIX}bigbud:ui-state:v1`)).toBe("launch-1");
    // A reload or dock reopen in the same process keeps the launch id.
    expect(claimCalmStartup("bigbud:ui-state:v1")).toBe(false);
    expect(claimCalmStartup("bigbud:terminal-state:v1")).toBe(true);

    __setCalmLaunchIdForTests("launch-2");
    expect(claimCalmStartup("bigbud:ui-state:v1")).toBe(true);
  });

  it("never claims inert storage or for a window that does not calm", () => {
    const values = installLocalStorage();
    __setCalmLaunchIdForTests("launch-1");
    expect(claimCalmStartup(null)).toBe(false);
    __setCalmLaunchIdForTests(null);
    expect(claimCalmStartup("bigbud:ui-state:v1")).toBe(false);
    expect(values.size).toBe(0);
  });

  it("does not calm when the marker cannot be stored", () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => null,
        setItem: () => {
          throw new Error("quota");
        },
      },
    });
    __setCalmLaunchIdForTests("launch-1");
    expect(claimCalmStartup("bigbud:ui-state:v1")).toBe(false);
  });
});

type State = { open: boolean; panes: string[] };

const close = (state: State): State => ({ ...state, open: false });

function createPersistStorage(initial: StorageValue<State> | null) {
  let stored = initial;
  const storage: PersistStorage<State> = {
    getItem: () => stored,
    setItem: (_name, value) => {
      stored = value;
    },
    removeItem: () => {
      stored = null;
    },
  };
  return { storage, read: () => stored };
}

describe("calm startup persist storage", () => {
  it("calms and writes back the first read, then reads normally", () => {
    installLocalStorage();
    __setCalmLaunchIdForTests("launch-1");
    const inner = createPersistStorage({ state: { open: true, panes: ["a"] }, version: 2 });
    const storage = withCalmStartupStorage(inner.storage, (name) => name, close)!;

    expect(storage.getItem("key")).toEqual({ state: { open: false, panes: ["a"] }, version: 2 });
    expect(inner.read()).toEqual({ state: { open: false, panes: ["a"] }, version: 2 });

    void storage.setItem("key", { state: { open: true, panes: ["a"] }, version: 2 });
    expect(storage.getItem("key")).toEqual({ state: { open: true, panes: ["a"] }, version: 2 });
  });

  it("leaves inert reads and non-calming windows untouched", () => {
    installLocalStorage();
    __setCalmLaunchIdForTests("launch-1");
    const inert = withCalmStartupStorage(createPersistStorage(null).storage, () => null, close)!;
    expect(inert.getItem("key")).toBeNull();

    __setCalmLaunchIdForTests(null);
    const value = { state: { open: true, panes: [] }, version: 2 };
    const storage = withCalmStartupStorage(createPersistStorage(value).storage, (n) => n, close)!;
    expect(storage.getItem("key")).toBe(value);
  });
});

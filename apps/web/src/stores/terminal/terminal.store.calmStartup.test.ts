import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createSpyStorage,
  installWindow,
  type SpyStorage,
} from "../../lib/backendScopedStorage.test.helpers";

const TERMINAL_KEY = "bigbud:terminal-state:v1";
const openDrawer = {
  terminalOpen: true,
  terminalHeight: 320,
  terminalIds: ["terminal-1", "terminal-2"],
  runningTerminalIds: ["terminal-2"],
  activeTerminalId: "terminal-2",
  terminalGroups: [{ id: "group-1", terminalIds: ["terminal-1", "terminal-2"] }],
  activeTerminalGroupId: "group-1",
};
const panelPane = { ...openDrawer, terminalIds: ["panel-1"], activeTerminalId: "panel-1" };

function savedTerminalState() {
  return JSON.stringify({
    state: {
      terminalStateByThreadId: { "thread-a": openDrawer },
      panelTerminalStateByThreadId: { "thread-a": { ...panelPane, terminalGroups: [] } },
    },
    version: 2,
  });
}

async function openWindow(storage: SpyStorage, launchId: string) {
  vi.resetModules();
  installWindow(storage);
  const calm = await import("../../lib/calmStartup");
  calm.__setCalmLaunchIdForTests(launchId);
  return import("./terminal.store");
}

afterEach(() => vi.unstubAllGlobals());

describe("calm startup for terminal drawers", () => {
  it("closes each drawer on a new launch but keeps its terminals and panes", async () => {
    const storage = createSpyStorage({ [TERMINAL_KEY]: savedTerminalState() });
    const { useTerminalStateStore } = await openWindow(storage, "launch-1");
    const state = useTerminalStateStore.getState();

    expect(state.terminalStateByThreadId["thread-a" as never]).toMatchObject({
      terminalOpen: false,
      terminalHeight: 320,
      terminalIds: ["terminal-1", "terminal-2"],
      activeTerminalId: "terminal-2",
      terminalGroups: [{ id: "group-1", terminalIds: ["terminal-1", "terminal-2"] }],
    });
    expect(state.panelTerminalStateByThreadId["thread-a" as never]?.terminalIds).toEqual([
      "panel-1",
    ]);
    const written = JSON.parse(storage.entries.get(TERMINAL_KEY)!);
    expect(written.state.terminalStateByThreadId["thread-a"]).toEqual({
      ...openDrawer,
      terminalOpen: false,
    });
  });

  it("keeps an open drawer open after a reload in the same launch", async () => {
    const storage = createSpyStorage({
      [TERMINAL_KEY]: savedTerminalState(),
      [`bigbud:calm-startup:v1:${TERMINAL_KEY}`]: "launch-1",
    });
    const { useTerminalStateStore } = await openWindow(storage, "launch-1");
    expect(
      useTerminalStateStore.getState().terminalStateByThreadId["thread-a" as never],
    ).toMatchObject({ terminalOpen: true, terminalIds: ["terminal-1", "terminal-2"] });
  });

  it("only flips the open flag and tolerates malformed drawers", async () => {
    const { closePersistedTerminalDrawers } = await import("./terminal.store.persistence");
    const state = {
      terminalStateByThreadId: { a: openDrawer, b: null },
      terminalLabelOverridesByThreadId: { a: { "terminal-1": "Shell" } },
    } as never;
    expect(closePersistedTerminalDrawers(state)).toEqual({
      terminalStateByThreadId: { a: { ...openDrawer, terminalOpen: false }, b: null },
      terminalLabelOverridesByThreadId: { a: { "terminal-1": "Shell" } },
    });
    expect(closePersistedTerminalDrawers({} as never)).toEqual({});
  });
});

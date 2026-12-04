import { beforeEach, describe, expect, it, vi } from "vitest";
import { terminalEventBufferKey } from "../stores/terminal/helpers.store";
import { useTerminalStateStore } from "../stores/terminal/terminal.store";
import {
  makeStartedTerminalEvent,
  resetTerminalStore,
  THREAD_ID as STORE_THREAD_ID,
} from "../stores/terminal/terminal.store.test.helpers";
import {
  navigateToTerminalFinished,
  terminalFinishedPaneTarget,
} from "./terminalFinished.navigation";

const THREAD_ID = "thread-1";
const TERMINAL_ID = "pane-1";
const GENERATION = "birth-1";

function makeNavigationState(overrides: { generation?: string | null; status?: string } = {}) {
  const viewLiveTerminalGeneration = vi.fn(
    (threadId: string, terminalId: string, generation: string) => {
      const pane = state.terminalStateByThreadId[threadId];
      const identity =
        state.terminalAgentVersionByKey[terminalEventBufferKey(threadId as never, terminalId)];
      return (
        !!pane?.terminalIds.includes(terminalId) &&
        identity?.status === "running" &&
        identity.runtimeGeneration === generation
      );
    },
  );
  const state = {
    viewLiveTerminalGeneration,
    terminalStateByThreadId: { [THREAD_ID]: { terminalIds: [TERMINAL_ID] } } as Record<
      string,
      { terminalIds: string[] }
    >,
    terminalAgentVersionByKey: {
      [terminalEventBufferKey(THREAD_ID as never, TERMINAL_ID)]: {
        runtimeGeneration: overrides.generation === undefined ? GENERATION : overrides.generation,
        status: overrides.status ?? "running",
      },
    },
  };
  return state;
}

describe("terminal finished pane target", () => {
  const finished = {
    terminalId: TERMINAL_ID,
    finishedAt: "2026-11-30T00:00:00.000Z",
    exitCode: 0,
    durationMs: 1000,
    source: "agent-hook" as const,
  };

  it("uses coordinated completion metadata as a birth-bound target", () => {
    expect(
      terminalFinishedPaneTarget({
        ...finished,
        agentCompletion: {
          runtimeGeneration: GENERATION,
          completionId: "completion-1",
          proof: "turn",
        },
      }),
    ).toEqual({ terminalId: TERMINAL_ID, runtimeGeneration: GENERATION });
  });

  it("keeps legacy markers and ordinary shell finishes thread-only", () => {
    expect(terminalFinishedPaneTarget(finished)).toBeUndefined();
    expect(
      terminalFinishedPaneTarget({ ...finished, source: "shell-integration" }),
    ).toBeUndefined();
  });
});

describe("terminal finished View navigation", () => {
  let state: ReturnType<typeof makeNavigationState>;
  let navigate: (threadId: string) => Promise<unknown>;
  let navigateCalls: string[];

  beforeEach(() => {
    state = makeNavigationState();
    navigateCalls = [];
    navigate = (threadId) => {
      navigateCalls.push(threadId);
      return Promise.resolve(undefined);
    };
  });

  it("selects and opens only the matching live pane after opening its thread", async () => {
    const viewed = await navigateToTerminalFinished({
      threadId: THREAD_ID,
      target: { terminalId: TERMINAL_ID, runtimeGeneration: GENERATION },
      navigate,
      readState: () => state,
    });

    expect(viewed).toBe(true);
    expect(navigateCalls).toEqual([THREAD_ID]);
    expect(state.viewLiveTerminalGeneration).toHaveBeenCalledWith(
      THREAD_ID,
      TERMINAL_ID,
      GENERATION,
    );
  });

  it("falls back to the thread when no reliable pane target was supplied", async () => {
    const viewed = await navigateToTerminalFinished({
      threadId: THREAD_ID,
      navigate,
      readState: () => state,
    });

    expect(viewed).toBe(false);
    expect(navigateCalls).toEqual([THREAD_ID]);
    expect(state.viewLiveTerminalGeneration).not.toHaveBeenCalled();
  });

  it.each([
    ["a replaced generation", { generation: "birth-2" }],
    ["a missing generation", { generation: null }],
    ["a closed pane", { status: "closed" }],
    ["an exited pane", { status: "terminated" }],
  ])("falls back to the thread for %s", async (_name, overrides) => {
    state = makeNavigationState(overrides);
    const viewed = await navigateToTerminalFinished({
      threadId: THREAD_ID,
      target: { terminalId: TERMINAL_ID, runtimeGeneration: GENERATION },
      navigate,
      readState: () => state,
    });

    expect(viewed).toBe(false);
    expect(state.viewLiveTerminalGeneration).toHaveBeenCalledWith(
      THREAD_ID,
      TERMINAL_ID,
      GENERATION,
    );
  });

  it("does not open an empty drawer when the pane disappeared", async () => {
    state.terminalStateByThreadId[THREAD_ID] = { terminalIds: [] };
    const viewed = await navigateToTerminalFinished({
      threadId: THREAD_ID,
      target: { terminalId: TERMINAL_ID, runtimeGeneration: GENERATION },
      navigate,
      readState: () => state,
    });

    expect(viewed).toBe(false);
    expect(state.viewLiveTerminalGeneration).toHaveBeenCalledWith(
      THREAD_ID,
      TERMINAL_ID,
      GENERATION,
    );
  });
});

describe("terminal finished View in the terminal store", () => {
  beforeEach(resetTerminalStore);

  function startPane(terminalId: string, generation: string): void {
    const event = makeStartedTerminalEvent(terminalId);
    if (event.type !== "started") throw new Error("Expected a started terminal event");
    useTerminalStateStore.getState().applyTerminalEvent({
      ...event,
      snapshot: { ...event.snapshot, runtimeGeneration: generation },
    });
  }

  it("reopens a minimized pane with its matching generation and keeps its selection", async () => {
    startPane(TERMINAL_ID, GENERATION);
    useTerminalStateStore.getState().newTerminal(STORE_THREAD_ID, "replacement-pane");
    useTerminalStateStore.getState().setActiveTerminal(STORE_THREAD_ID, "replacement-pane");
    useTerminalStateStore.getState().setTerminalOpen(STORE_THREAD_ID, false);
    useTerminalStateStore.getState().setTerminalLayout(STORE_THREAD_ID, "chat-only");
    const before = useTerminalStateStore.getState().terminalStateByThreadId[STORE_THREAD_ID];

    const viewed = await navigateToTerminalFinished({
      threadId: STORE_THREAD_ID,
      target: { terminalId: TERMINAL_ID, runtimeGeneration: GENERATION },
      navigate: () => Promise.resolve(undefined),
      readState: () => useTerminalStateStore.getState(),
    });

    const after = useTerminalStateStore.getState().terminalStateByThreadId[STORE_THREAD_ID];
    expect(viewed).toBe(true);
    expect(after?.terminalOpen).toBe(true);
    expect(after?.terminalIds).toEqual(before?.terminalIds);
    expect(after?.activeTerminalId).toBe(TERMINAL_ID);
    expect(useTerminalStateStore.getState().terminalLayoutByThreadId[STORE_THREAD_ID]).toBe(
      "split",
    );
  });

  it("does not focus or create a replacement when the pane is unavailable", async () => {
    const viewed = await navigateToTerminalFinished({
      threadId: STORE_THREAD_ID,
      target: { terminalId: TERMINAL_ID, runtimeGeneration: GENERATION },
      navigate: () => Promise.resolve(undefined),
      readState: () => useTerminalStateStore.getState(),
    });

    const state = useTerminalStateStore.getState().terminalStateByThreadId[STORE_THREAD_ID];
    expect(viewed).toBe(false);
    expect(state?.terminalIds ?? []).toEqual([]);
    expect(state?.terminalOpen ?? false).toBe(false);
  });

  it("does not focus or create a replacement when the pane is dismissed", async () => {
    startPane(TERMINAL_ID, GENERATION);
    useTerminalStateStore.setState({
      dismissedTerminalPanes: {
        [JSON.stringify([STORE_THREAD_ID, TERMINAL_ID])]: {
          threadId: STORE_THREAD_ID,
          terminalId: TERMINAL_ID,
        },
      },
    });

    const viewed = await navigateToTerminalFinished({
      threadId: STORE_THREAD_ID,
      target: { terminalId: TERMINAL_ID, runtimeGeneration: GENERATION },
      navigate: () => Promise.resolve(undefined),
      readState: () => useTerminalStateStore.getState(),
    });

    const state = useTerminalStateStore.getState().terminalStateByThreadId[STORE_THREAD_ID];
    expect(viewed).toBe(false);
    expect(state?.terminalOpen).toBe(false);
    expect(state?.terminalIds).toEqual([TERMINAL_ID]);
  });

  it("does not open or focus a pane whose generation was replaced", async () => {
    startPane(TERMINAL_ID, "replacement-generation");
    useTerminalStateStore.getState().newTerminal(STORE_THREAD_ID, "replacement-pane");
    useTerminalStateStore.getState().setActiveTerminal(STORE_THREAD_ID, "replacement-pane");
    useTerminalStateStore.getState().setTerminalOpen(STORE_THREAD_ID, false);
    const before = useTerminalStateStore.getState().terminalStateByThreadId[STORE_THREAD_ID];

    const viewed = await navigateToTerminalFinished({
      threadId: STORE_THREAD_ID,
      target: { terminalId: TERMINAL_ID, runtimeGeneration: GENERATION },
      navigate: () => Promise.resolve(undefined),
      readState: () => useTerminalStateStore.getState(),
    });

    const after = useTerminalStateStore.getState().terminalStateByThreadId[STORE_THREAD_ID];
    expect(viewed).toBe(false);
    expect(after?.terminalOpen).toBe(false);
    expect(after?.activeTerminalId).toBe("replacement-pane");
    expect(after?.terminalIds).toEqual(before?.terminalIds);
  });
});

it("navigates to the thread if the pane snapshot lookup fails", async () => {
  const navigate = vi.fn(async () => undefined);
  const state = makeNavigationState();
  const viewed = await navigateToTerminalFinished({
    threadId: THREAD_ID,
    target: { terminalId: TERMINAL_ID, runtimeGeneration: GENERATION },
    navigate,
    readSnapshot: async () => {
      throw new Error("snapshot unavailable");
    },
    readState: () => state,
  });
  expect(navigate).toHaveBeenCalledWith(THREAD_ID);
  expect(viewed).toBe(false);
  expect(state.viewLiveTerminalGeneration).not.toHaveBeenCalled();
});

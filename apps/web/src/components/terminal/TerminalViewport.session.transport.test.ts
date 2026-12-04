import { afterEach, describe, expect, it } from "vitest";
import type { TerminalSessionSnapshot } from "@bigbud/contracts/workspace/terminal.ts";
import { useTerminalStateStore, terminalEventBufferKey } from "../../stores/terminal";
import { recordTerminalTransportOutcome } from "./TerminalViewport.session.transport";

const outcome = { actualTransport: "direct-ssh", attemptedAgent: false } as const;
const snapshot = (status: "running" | "error", transportOutcome?: typeof outcome) =>
  ({
    threadId: "thread-transport",
    terminalId: "pane-transport",
    dropPathMode: "posix",
    cwd: "/workspace",
    worktreePath: null,
    status,
    pid: status === "running" ? 123 : null,
    history: "",
    ...(transportOutcome ? { transportOutcome } : {}),
    exitCode: null,
    exitSignal: null,
    updatedAt: "2026-12-03T00:00:00.000Z",
  }) as TerminalSessionSnapshot;

const key = terminalEventBufferKey("thread-transport" as never, "pane-transport");
afterEach(() => useTerminalStateStore.setState({ terminalTransportOutcomesByKey: {} }));

describe("terminal transport outcome retention", () => {
  it("retains only outcome metadata from a successful shell-open snapshot", () => {
    recordTerminalTransportOutcome(snapshot("running", outcome));
    expect(useTerminalStateStore.getState().terminalTransportOutcomesByKey[key]).toEqual(outcome);

    recordTerminalTransportOutcome(snapshot("error", outcome));
    expect(useTerminalStateStore.getState().terminalTransportOutcomesByKey[key]).toBeUndefined();
  });

  it("clears stale metadata when a successful old-server snapshot omits the optional field", () => {
    recordTerminalTransportOutcome(snapshot("running", outcome));
    recordTerminalTransportOutcome(snapshot("running"));
    expect(useTerminalStateStore.getState().terminalTransportOutcomesByKey[key]).toBeUndefined();
  });
});

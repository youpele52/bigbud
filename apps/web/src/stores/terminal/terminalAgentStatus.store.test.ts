import { beforeEach, describe, expect, it } from "vitest";
import type { TerminalWorkActivity } from "@bigbud/contracts/workspace/terminal.activity.ts";
import {
  applyTerminalAgentStatus,
  resetTerminalAgentStatuses,
  threadHasAgentWorking,
  threadAgentPrompt,
  useTerminalAgentStatusStore,
} from "./terminalAgentStatus.store";

const item = (agentStatus: TerminalWorkActivity["agentStatus"]): TerminalWorkActivity => ({
  type: "workActivity",
  threadId: "t",
  terminalId: "p",
  createdAt: "2026-12-01T00:00:00.000Z",
  ...(agentStatus === undefined ? {} : { agentStatus }),
});
const read = () => Object.values(useTerminalAgentStatusStore.getState().statuses)[0];

describe("terminal agent status store", () => {
  beforeEach(resetTerminalAgentStatuses);

  it("fences revisions within a generation and lets a new generation replace it", () => {
    applyTerminalAgentStatus(item({ runtimeGeneration: "g1", revision: "3", state: "working" }));
    applyTerminalAgentStatus(item({ runtimeGeneration: "g1", revision: "2", state: "error" }));
    expect(read()?.state).toBe("working");
    applyTerminalAgentStatus(item(undefined));
    expect(read()?.state).toBe("working");
    applyTerminalAgentStatus(item({ runtimeGeneration: "g2", revision: "1", state: "idle" }));
    expect(read()).toEqual({ runtimeGeneration: "g2", revision: "1", state: "idle" });
    applyTerminalAgentStatus(item(null));
    expect(read()).toBeUndefined();
  });

  it("drops everything on reset so a resubscription replay is authoritative", () => {
    applyTerminalAgentStatus(
      item({ runtimeGeneration: "g1", revision: "1", state: "needs-approval" }),
    );
    resetTerminalAgentStatuses();
    expect(read()).toBeUndefined();
  });

  it("scopes approval attention to the exact thread", () => {
    applyTerminalAgentStatus(
      item({ runtimeGeneration: "g1", revision: "1", state: "needs-approval" }),
    );
    const { statuses } = useTerminalAgentStatusStore.getState();
    expect(threadAgentPrompt(statuses, "t")).toBe("needs-approval");
    expect(threadAgentPrompt(statuses, "t2")).toBeNull();
    expect(threadAgentPrompt(statuses, "")).toBeNull();
  });

  it("shows a question only in its owning thread", () => {
    applyTerminalAgentStatus(
      item({ runtimeGeneration: "g1", revision: "1", state: "needs-input" }),
    );
    const { statuses } = useTerminalAgentStatusStore.getState();
    expect(threadAgentPrompt(statuses, "t")).toBe("needs-input");
    expect(threadAgentPrompt(statuses, "t2")).toBeNull();
  });

  it("surfaces working when any pane in the thread is working", () => {
    applyTerminalAgentStatus(item({ runtimeGeneration: "g1", revision: "1", state: "idle" }));
    useTerminalAgentStatusStore.setState((state) => ({
      statuses: {
        ...state.statuses,
        [JSON.stringify(["t", "second-pane"])]: {
          runtimeGeneration: "g2",
          revision: "1",
          state: "working",
        },
        [JSON.stringify(["other-thread", "pane"])]: {
          runtimeGeneration: "g3",
          revision: "1",
          state: "working",
        },
      },
    }));
    const { statuses } = useTerminalAgentStatusStore.getState();
    expect(threadHasAgentWorking(statuses, "t")).toBe(true);
    expect(threadHasAgentWorking(statuses, "other-thread")).toBe(true);
    expect(threadHasAgentWorking(statuses, "missing")).toBe(false);
  });
});

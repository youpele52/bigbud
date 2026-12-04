import { describe, expect, it } from "vitest";
import type { TerminalFinishedItem } from "@bigbud/contracts/workspace/terminal.activity.ts";
import {
  buildTerminalFinishedCopy,
  terminalFinishedNotificationKey,
} from "./terminalFinished.logic";

const structuredFinish: TerminalFinishedItem = {
  terminalId: "pane-1",
  finishedAt: "2026-11-30T00:00:00.000Z",
  exitCode: 0,
  durationMs: 1_000,
  source: "agent-hook",
  agentCompletion: {
    runtimeGeneration: "generation-1",
    completionId: "completion-1",
    proof: "turn",
  },
};

describe("structured terminal completion notification", () => {
  it("uses truthful task or turn copy and deterministic title fallback", () => {
    expect(
      buildTerminalFinishedCopy(
        {
          ...structuredFinish,
          agentCompletion: { ...structuredFinish.agentCompletion!, proof: "task" },
        },
        "Thread name",
        "Pane name",
        "Claude Code",
      ),
    ).toEqual({
      title: "Task completed",
      body: "“Thread name” has completed its task.",
      type: "success",
    });
    expect(
      buildTerminalFinishedCopy(structuredFinish, undefined, "Pane name", "Claude Code"),
    ).toEqual({ title: "Turn finished", body: "“Pane name” finished its turn.", type: "success" });
    expect(buildTerminalFinishedCopy(structuredFinish, undefined)).toEqual({
      title: "Turn finished",
      body: "“Terminal agent” finished its turn.",
      type: "success",
    });
    expect(
      buildTerminalFinishedCopy(
        {
          ...structuredFinish,
          agentCompletion: { ...structuredFinish.agentCompletion!, title: "Native title" },
        },
        "Thread name",
      ).body,
    ).toBe("“Native title” finished its turn.");
  });

  it("deduplicates structured completions by pane birth and completion identity", () => {
    const repeated = {
      ...structuredFinish,
      finishedAt: "2026-11-30T00:00:01.000Z",
    };
    expect(terminalFinishedNotificationKey("thread-1", repeated)).toBe(
      terminalFinishedNotificationKey("thread-1", structuredFinish),
    );
    expect(
      terminalFinishedNotificationKey("thread-1", {
        ...structuredFinish,
        agentCompletion: {
          ...structuredFinish.agentCompletion!,
          runtimeGeneration: "generation-2",
        },
      }),
    ).not.toBe(terminalFinishedNotificationKey("thread-1", structuredFinish));
    expect(terminalFinishedNotificationKey("thread-2", structuredFinish)).not.toBe(
      terminalFinishedNotificationKey("thread-1", structuredFinish),
    );
    const legacy: TerminalFinishedItem = {
      terminalId: "pane-1",
      finishedAt: "2026-11-30T00:00:00.000Z",
      exitCode: 0,
      durationMs: 1_000,
      source: "agent-hook",
    };
    expect(terminalFinishedNotificationKey("thread-1", legacy)).toBe(
      "thread-1:pane-1:2026-11-30T00:00:00.000Z",
    );
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalWorkActivity } from "@bigbud/contracts/workspace/terminal.activity.ts";
import { TerminalAgentStatusNotifier } from "./terminalAgentStatus.logic.ts";

const statusItem = (
  terminalId: string,
  revision: string,
  state:
    | "idle"
    | "working"
    | "needs-approval"
    | "needs-input"
    | "finished"
    | "error"
    | "unknown"
    | null,
  runtimeGeneration = "g1",
): TerminalWorkActivity => ({
  type: "workActivity",
  threadId: "thread-1",
  terminalId,
  createdAt: "2026-12-01T00:00:00.000Z",
  agentStatus: state === null ? null : { runtimeGeneration, revision, state },
});

describe("terminal agent status notifications", () => {
  const add = vi.fn(() => `toast-${add.mock.calls.length}`);
  const update = vi.fn();
  const close = vi.fn();
  let notifier: TerminalAgentStatusNotifier;

  beforeEach(() => {
    add.mockClear();
    update.mockClear();
    close.mockClear();
    notifier = new TerminalAgentStatusNotifier({ add, update, close });
  });

  it("keeps working quiet, notifies on approval once, and coalesces panes by thread", () => {
    notifier.apply(statusItem("one", "1", "idle"));
    notifier.apply(statusItem("one", "2", "working"));
    expect(add).not.toHaveBeenCalled();

    notifier.apply(statusItem("one", "3", "needs-approval"));
    expect(add).toHaveBeenCalledWith({
      type: "warning",
      title: "Terminal agent needs approval",
      description: "A terminal agent is waiting for your approval.",
      threadId: "thread-1",
    });
    notifier.apply(statusItem("one", "3", "needs-approval"));
    notifier.apply(statusItem("two", "1", "idle", "g2"));
    notifier.apply(statusItem("two", "2", "needs-approval", "g2"));
    expect(add).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(
      "toast-1",
      expect.objectContaining({
        description: "2 terminal agents are waiting for your approval.",
      }),
    );

    notifier.apply(statusItem("one", "4", "working"));
    expect(close).not.toHaveBeenCalled();
    notifier.apply(statusItem("two", "3", "working", "g2"));
    expect(close).toHaveBeenCalledWith("toast-1");
  });

  it("keeps questions separate from approvals and closes them on resolution or cancellation", () => {
    notifier.apply(statusItem("one", "1", "needs-input"));
    notifier.apply(statusItem("one", "2", "needs-input"));
    expect(add).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Terminal agent has a question",
        description: "A terminal agent is waiting for your answer.",
      }),
    );
    notifier.apply(statusItem("two", "1", "needs-approval"));
    notifier.apply(statusItem("one", "3", "working"));
    expect(close).toHaveBeenCalledWith("toast-1");
    expect(close).not.toHaveBeenCalledWith("toast-2");
    notifier.apply(statusItem("one", "4", "needs-input"));
    notifier.apply(statusItem("one", "5", null));
    expect(close).toHaveBeenCalledWith("toast-3");
  });

  it("rebases known panes on reconnect without toasting replayed approval or error snapshots", () => {
    notifier.apply(statusItem("pane", "1", "working"));
    notifier.apply(statusItem("pane", "2", "needs-approval"));
    expect(add).toHaveBeenCalledTimes(1);

    notifier.resubscribe();
    expect(close).not.toHaveBeenCalled();
    notifier.apply({ ...statusItem("pane", "3", "needs-approval"), agentStatusSnapshot: true });
    notifier.finishReplay();
    expect(close).not.toHaveBeenCalled();
    notifier.apply(statusItem("pane", "4", "needs-approval"));
    expect(add).toHaveBeenCalledTimes(1);

    notifier.resubscribe();
    notifier.apply({ ...statusItem("pane", "5", "error"), agentStatusSnapshot: true });
    notifier.finishReplay();
    expect(close).toHaveBeenCalledExactlyOnceWith("toast-1");
    expect(add).toHaveBeenCalledTimes(1);
  });

  it.each(["needs-approval", "needs-input", "error"] as const)(
    "notifies on the first live %s but not an initial snapshot",
    (state) => {
      notifier.apply({ ...statusItem("old", "1", state), agentStatusSnapshot: true });
      expect(add).not.toHaveBeenCalled();
      notifier.apply(statusItem("new", "1", state));
      expect(add).toHaveBeenCalledTimes(1);
    },
  );

  it("closes a previous approval if the pane is absent after replay", () => {
    notifier.apply(statusItem("gone", "1", "needs-approval"));
    notifier.resubscribe();
    notifier.finishReplay();
    expect(close).toHaveBeenCalledExactlyOnceWith("toast-1");
  });

  it("raises one error toast for a verified error transition, not for finished status", () => {
    notifier.apply(statusItem("pane", "1", "working"));
    notifier.apply(statusItem("pane", "2", "error"));
    notifier.apply(statusItem("pane", "2", "error"));
    notifier.apply(statusItem("pane", "3", "finished"));
    expect(add).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith({
      type: "error",
      title: "Terminal agent error",
      description: "A terminal agent reported an error in terminal pane.",
      threadId: "thread-1",
    });
    // Finished work is toasted by TerminalFinishedNotifications from the correlated `finished` item.
  });
});

import type {
  TerminalAgentStatus,
  TerminalWorkActivity,
} from "@bigbud/contracts/workspace/terminal.activity.ts";

export interface TerminalAgentStatusToast {
  readonly type: "warning" | "error";
  readonly title: string;
  readonly description: string;
  readonly threadId: string;
}

export interface TerminalAgentStatusToastSink {
  readonly add: (toast: TerminalAgentStatusToast) => string;
  readonly update: (id: string, toast: TerminalAgentStatusToast) => void;
  readonly close: (id: string) => void;
}

interface PaneStatus {
  readonly threadId: string;
  readonly terminalId: string;
  readonly status: TerminalAgentStatus;
}

const paneKey = (threadId: string, terminalId: string) => JSON.stringify([threadId, terminalId]);

/** Emits only live status transitions; terminal-finished events have their own notification owner. */
export class TerminalAgentStatusNotifier {
  private readonly statuses = new Map<string, PaneStatus>();
  private readonly approvalToasts = new Map<string, string>();
  private readonly replayPending = new Set<string>();
  private readonly notifiedErrors = new Set<string>();

  constructor(private readonly toasts: TerminalAgentStatusToastSink) {}

  /** A resubscription replays snapshots; rebase known panes without notifying for missed transitions. */
  resubscribe(): void {
    this.replayPending.clear();
    for (const key of this.statuses.keys()) this.replayPending.add(key);
  }

  finishReplay(): void {
    const affected = new Set<string>();
    for (const key of this.replayPending) {
      const old = this.statuses.get(key);
      if (old) affected.add(old.threadId);
      this.statuses.delete(key);
    }
    this.replayPending.clear();
    for (const threadId of affected) this.syncApproval(threadId, false);
  }

  apply(item: TerminalWorkActivity): void {
    if (item.agentStatus === undefined) return;
    const key = paneKey(item.threadId, item.terminalId);
    const previous = this.statuses.get(key)?.status;
    const next = item.agentStatus;

    const awaitingBaseline = this.replayPending.delete(key);

    if (!next) {
      this.statuses.delete(key);
      this.syncApproval(item.threadId, false);
      return;
    }
    if (
      !(awaitingBaseline && item.agentStatusSnapshot) &&
      previous?.runtimeGeneration === next.runtimeGeneration &&
      BigInt(next.revision) <= BigInt(previous.revision)
    )
      return;

    this.statuses.set(key, { threadId: item.threadId, terminalId: item.terminalId, status: next });
    if (previous?.runtimeGeneration === next.runtimeGeneration && previous.state === next.state)
      return;
    const liveApproval = !item.agentStatusSnapshot && next.state === "needs-approval";
    this.syncApproval(item.threadId, liveApproval);
    if (item.agentStatusSnapshot) return;
    if (next.state === "error") {
      const identity = `${key}:${next.runtimeGeneration}:${next.revision}`;
      if (this.notifiedErrors.has(identity)) return;
      this.notifiedErrors.add(identity);
      if (this.notifiedErrors.size > 256)
        this.notifiedErrors.delete(this.notifiedErrors.values().next().value as string);
      this.toasts.add({
        type: "error",
        title: "Terminal agent error",
        description: `A terminal agent reported an error in terminal ${item.terminalId}.`,
        threadId: item.threadId,
      });
    }
  }

  dispose(): void {
    for (const id of this.approvalToasts.values()) this.toasts.close(id);
    this.approvalToasts.clear();
    this.replayPending.clear();
  }

  private syncApproval(threadId: string, allowNewToast = true): void {
    const count = [...this.statuses.values()].filter(
      (entry) => entry.threadId === threadId && entry.status.state === "needs-approval",
    ).length;
    const existing = this.approvalToasts.get(threadId);
    if (count === 0) {
      if (existing) this.toasts.close(existing);
      this.approvalToasts.delete(threadId);
      return;
    }
    const toast: TerminalAgentStatusToast = {
      type: "warning",
      title: "Terminal agent needs approval",
      description:
        count === 1
          ? "A terminal agent is waiting for your approval."
          : `${count} terminal agents are waiting for your approval.`,
      threadId,
    };
    if (existing) this.toasts.update(existing, toast);
    else if (allowNewToast) this.approvalToasts.set(threadId, this.toasts.add(toast));
  }
}

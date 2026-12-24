import type {
  TerminalAgentStatus,
  TerminalWorkActivity,
} from "@bigbud/contracts/workspace/terminal.activity.ts";
import { create } from "zustand";

const key = (threadId: string, terminalId: string) => JSON.stringify([threadId, terminalId]);

/**
 * Live structured agent status per pane. App-session only: a resubscription clears it and the
 * server replays the current set, so stale facts never survive an outage.
 */
export const useTerminalAgentStatusStore = create<{
  statuses: Record<string, TerminalAgentStatus>;
}>(() => ({ statuses: {} }));

/** Same generation must advance its revision; a new generation replaces the old one. */
export function applyTerminalAgentStatus(item: TerminalWorkActivity): void {
  if (item.agentStatus === undefined) return;
  const id = key(item.threadId, item.terminalId);
  useTerminalAgentStatusStore.setState((state) => {
    const previous = state.statuses[id];
    const next = item.agentStatus;
    if (!next) {
      if (!previous) return state;
      const { [id]: _removed, ...rest } = state.statuses;
      return { statuses: rest };
    }
    if (
      previous?.runtimeGeneration === next.runtimeGeneration &&
      BigInt(next.revision) <= BigInt(previous.revision)
    )
      return state;
    return { statuses: { ...state.statuses, [id]: next } };
  });
}

export function resetTerminalAgentStatuses(): void {
  useTerminalAgentStatusStore.setState({ statuses: {} });
}

export function useTerminalAgentStatus(
  threadId: string,
  terminalId: string,
): TerminalAgentStatus | undefined {
  return useTerminalAgentStatusStore((state) => state.statuses[key(threadId, terminalId)]);
}

function threadHasState(
  statuses: Record<string, TerminalAgentStatus>,
  threadId: string,
  state: TerminalAgentStatus["state"],
): boolean {
  const prefix = JSON.stringify([threadId, ""]).slice(0, -3);
  return Object.entries(statuses).some(
    ([id, status]) => status.state === state && id.startsWith(prefix),
  );
}

/** Prioritize permission decisions over questions in other panes. */
export function threadAgentPrompt(statuses: Record<string, TerminalAgentStatus>, threadId: string) {
  if (threadHasState(statuses, threadId, "needs-approval")) return "needs-approval" as const;
  return threadHasState(statuses, threadId, "needs-input") ? ("needs-input" as const) : null;
}

/** Whether any pane has verified active agent work, regardless of other pane states. */
export function threadHasAgentWorking(
  statuses: Record<string, TerminalAgentStatus>,
  threadId: string,
): boolean {
  return threadHasState(statuses, threadId, "working");
}

export function useThreadAgentPrompt(threadId: string) {
  return useTerminalAgentStatusStore((state) => threadAgentPrompt(state.statuses, threadId));
}

export function useThreadHasAgentWorking(threadId: string): boolean {
  return useTerminalAgentStatusStore((state) => threadHasAgentWorking(state.statuses, threadId));
}

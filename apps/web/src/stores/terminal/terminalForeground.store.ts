import type { TerminalEvent } from "@bigbud/contracts";
import { create } from "zustand";

/** What the server last said about the program in front of one pane. */
export interface TerminalForegroundEntry {
  readonly running: boolean;
  /** False while the server cannot see the pane's programs (inspection down, WSL). */
  readonly known: boolean;
}

/**
 * App-session state, never persisted. A pane without an entry has sent no `activity` since it
 * started, so its foreground counts as unknown. Events from older servers lack `subprocessKnown`
 * and count as known.
 */
export interface TerminalForegroundState {
  readonly byKey: Readonly<Record<string, TerminalForegroundEntry>>;
}

export const terminalForegroundKey = (threadId: string, terminalId: string) =>
  `${threadId}\u0000${terminalId}`;

export function applyForegroundEvents(
  state: TerminalForegroundState,
  events: ReadonlyArray<TerminalEvent>,
): TerminalForegroundState {
  let byKey = state.byKey;
  const set = (key: string, entry: TerminalForegroundEntry | null) => {
    const previous = byKey[key];
    if (entry === null) {
      if (previous === undefined) return;
      const { [key]: _removed, ...rest } = byKey;
      byKey = rest;
      return;
    }
    if (previous?.running === entry.running && previous.known === entry.known) return;
    byKey = { ...byKey, [key]: entry };
  };
  for (const event of events) {
    const key = terminalForegroundKey(event.threadId, event.terminalId);
    if (event.type === "activity")
      set(key, { running: event.hasRunningSubprocess, known: event.subprocessKnown ?? true });
    else if (event.type === "started" || event.type === "restarted" || event.type === "exited")
      set(key, null);
  }
  return byKey === state.byKey ? state : { byKey };
}

export const useTerminalForegroundStore = create<TerminalForegroundState>(() => ({ byKey: {} }));

export function applyTerminalForegroundEvents(events: ReadonlyArray<TerminalEvent>): void {
  useTerminalForegroundStore.setState((state) => applyForegroundEvents(state, events));
}

export function readTerminalForeground(
  threadId: string,
  terminalId: string,
): TerminalForegroundEntry | undefined {
  return useTerminalForegroundStore.getState().byKey[terminalForegroundKey(threadId, terminalId)];
}

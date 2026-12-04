import type { TerminalWorkActivity } from "@bigbud/contracts/workspace/terminal.activity.ts";

type Listener = (item: TerminalWorkActivity) => void;
type ResubscribeListener = (phase: "start" | "complete") => void;
const listeners = new Set<Listener>();
const resubscribeListeners = new Set<ResubscribeListener>();

/** Live terminal work items from the global terminal stream, for notification consumers. */
export function emitTerminalWorkActivity(item: TerminalWorkActivity): void {
  for (const listener of listeners) listener(item);
}

export function onTerminalWorkActivity(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Signals that the following agent status items may be subscription snapshots, not transitions. */
export function emitTerminalWorkResubscribe(phase: "start" | "complete"): void {
  for (const listener of resubscribeListeners) listener(phase);
}

export function onTerminalWorkResubscribe(listener: ResubscribeListener): () => void {
  resubscribeListeners.add(listener);
  return () => {
    resubscribeListeners.delete(listener);
  };
}

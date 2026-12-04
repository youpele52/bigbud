import type { ThreadId } from "@bigbud/contracts";

import { readNativeApi } from "../../rpc/nativeApi";
import { useTerminalStateStore } from "../../stores/terminal";
import { runningTerminalsSummary } from "../terminal/RunningTerminalList.logic";
import { isTerminalBusy, requestTerminalClose } from "../terminal/terminalCloseGuard";
import { closeTerminalConfirmed } from "../terminal/terminalLifecycle.operations";
import { useTerminalCloseConfirmationStore } from "../../stores/terminal/terminalCloseConfirmation.store";
import { useTerminalLivenessStore } from "../../stores/terminal/terminalLiveness.store";
import { toastManager } from "../ui/toast";

interface TerminalTarget {
  readonly threadId: ThreadId;
  readonly terminalId: string;
  /** Fallback only; the pane's own launch target is authoritative. */
  readonly executionTargetId?: string | undefined;
}

/** The confirmed server close, then the pane leaves whichever surface holds it. */
function closeNow(target: TerminalTarget): void {
  const api = readNativeApi();
  if (!api) return;
  void closeTerminalConfirmed({
    api,
    threadId: target.threadId,
    terminalId: target.terminalId,
    executionTargetId: target.executionTargetId,
    onConfirmed: () => {
      const store = useTerminalStateStore.getState();
      store.closeTerminal(target.threadId, target.terminalId);
      store.closePanelTerminal(target.threadId, target.terminalId);
    },
  });
}

/** Close from the project list: asks first when the terminal is busy. */
export function closeProjectTerminal(target: TerminalTarget): void {
  requestTerminalClose({
    threadId: target.threadId,
    terminalId: target.terminalId,
    close: () => closeNow(target),
  });
}

/**
 * "Close idle": closes each at once. A terminal that turned busy since the list rendered is
 * skipped rather than prompted, so one bulk action never stacks several confirmations.
 */
export function closeIdleProjectTerminals(targets: ReadonlyArray<TerminalTarget>): void {
  for (const target of targets)
    if (!isTerminalBusy(target.threadId, target.terminalId)) closeNow(target);
}

/** Remote shells running in the background, stopped as one batch after the same confirmation. */
export interface BackgroundTerminalBatch {
  readonly count: number;
  readonly busyLabels: ReadonlyArray<string>;
  readonly stopAll: () => void;
}

/**
 * "Close all": always asks once for the whole batch (open panes and background shells), naming
 * the terminals still running, then closes each without a per-terminal prompt.
 */
export function closeAllProjectTerminals(
  targets: ReadonlyArray<TerminalTarget>,
  busyLabels: ReadonlyArray<string>,
  background?: BackgroundTerminalBatch,
): void {
  const hidden = background?.count ?? 0;
  const count = targets.length + hidden;
  if (count === 0) return;
  const noun = count === 1 ? "terminal" : "terminals";
  const running = runningTerminalsSummary([...busyLabels, ...(background?.busyLabels ?? [])]);
  const split = hidden > 0 ? `${targets.length} open, ${hidden} in background. ` : "";
  const effect =
    hidden === 0
      ? "Closing stops them and deletes their history."
      : targets.length === 0
        ? "Closing stops their shells on the server."
        : "Closing stops them all; open panes also lose their history.";
  useTerminalCloseConfirmationStore.getState().request({
    title: `Close all ${count} ${noun}?`,
    description: `${split}${running} ${effect}`,
    confirmLabel: "Close all",
    watch: null,
    close: () => {
      // Skip terminals that ended while the dialog was open; there is nothing left to close.
      const live = useTerminalLivenessStore.getState().byThreadId;
      for (const target of targets)
        if (live[target.threadId]?.[target.terminalId] !== undefined) closeNow(target);
      if (hidden > 0) background?.stopAll();
    },
  });
}

/** Cancel a pending idle close, as the idle-warning toast's "Keep open" does. */
export async function keepProjectTerminalOpen(target: TerminalTarget): Promise<void> {
  const keepOpen = readNativeApi()?.terminal.keepOpen;
  if (!keepOpen) return;
  try {
    await keepOpen({ threadId: target.threadId, terminalId: target.terminalId });
  } catch (error) {
    toastManager.add({
      type: "error",
      title: "Could not keep the terminal open",
      description: error instanceof Error ? error.message : "Try again.",
    });
  }
}

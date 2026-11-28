import type { ThreadId } from "@bigbud/contracts";

import { useTerminalStateStore } from "../../stores/terminal";
import { useTerminalCloseConfirmationStore } from "../../stores/terminal/terminalCloseConfirmation.store";
import { useTerminalLivenessStore } from "../../stores/terminal/terminalLiveness.store";
import { terminalPaneLabel } from "./terminalPaneLabel";

/**
 * Whether the server reports a program in front of this terminal. A terminal without a liveness
 * entry is not running (exits remove the entry), so it counts as not busy.
 */
export function isTerminalBusy(threadId: string, terminalId: string): boolean {
  return useTerminalLivenessStore.getState().byThreadId[threadId]?.[terminalId]?.busy === true;
}

export interface TerminalCloseOptions {
  /** The shell already exited: its pane is removed without asking, whatever liveness says. */
  readonly exited?: boolean;
}

/** A surface's close action; the session-exit path passes `{ exited: true }`. */
export type CloseTerminalHandler = (terminalId: string, options?: TerminalCloseOptions) => void;

/** The question asked before ending a busy terminal; `describe` receives its label. */
export interface TerminalClosePrompt {
  readonly title: string;
  readonly describe: (label: string) => string;
  readonly confirmLabel: string;
}

const CLOSE_PROMPT: TerminalClosePrompt = {
  title: "Close running terminal?",
  describe: (label) =>
    `A process is still running in “${label}”. Closing stops it and deletes its history.`,
  confirmLabel: "Close terminal",
};

/**
 * Every terminal close goes through here: an idle or exited terminal closes at once, a busy one
 * asks first. `close` performs the confirmed server close.
 */
export function requestTerminalClose(input: {
  readonly threadId: ThreadId;
  readonly terminalId: string;
  readonly close: () => void;
  readonly options?: TerminalCloseOptions | undefined;
  /** Wording for actions that end the terminal differently (e.g. a remote Stop). */
  readonly prompt?: TerminalClosePrompt | undefined;
}): void {
  if (input.options?.exited || !isTerminalBusy(input.threadId, input.terminalId)) {
    input.close();
    return;
  }
  const label = terminalPaneLabel(
    useTerminalStateStore.getState(),
    input.threadId,
    input.terminalId,
  );
  const prompt = input.prompt ?? CLOSE_PROMPT;
  useTerminalCloseConfirmationStore.getState().request({
    title: prompt.title,
    description: prompt.describe(label),
    confirmLabel: prompt.confirmLabel,
    watch: { threadId: input.threadId, terminalId: input.terminalId },
    close: input.close,
  });
}

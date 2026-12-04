import { ThreadId, type TerminalSessionSnapshot } from "@bigbud/contracts";
import type { TerminalFinishedItem } from "@bigbud/contracts/workspace/terminal.activity.ts";

/** Internal UI target for a structured completion carrying the pane's runtime birth. */
export interface TerminalFinishedPaneTarget {
  readonly terminalId: string;
  readonly runtimeGeneration: string;
}

/** Read only the typed completion metadata; legacy markers remain thread-only. */
export function terminalFinishedPaneTarget(
  item: TerminalFinishedItem,
): TerminalFinishedPaneTarget | undefined {
  if (item.source !== "agent-hook" || !item.agentCompletion) return undefined;
  return {
    terminalId: item.terminalId,
    runtimeGeneration: item.agentCompletion.runtimeGeneration,
  };
}

interface TerminalFinishedNavigationActions {
  readonly viewLiveTerminalGeneration: (
    threadId: ReturnType<typeof ThreadId.makeUnsafe>,
    terminalId: string,
    generation: string,
  ) => boolean;
}

/** Always opens the owning thread; selects a pane only when its exact live generation is known. */
export async function navigateToTerminalFinished(input: {
  readonly threadId: string;
  readonly target?: TerminalFinishedPaneTarget;
  readonly navigate: (threadId: string) => Promise<unknown>;
  readonly readSnapshot?: (
    threadId: ReturnType<typeof ThreadId.makeUnsafe>,
    terminalId: string,
  ) => Promise<TerminalSessionSnapshot | null>;
  readonly hydrateSnapshot?: (snapshot: TerminalSessionSnapshot) => void;
  readonly readState: () => TerminalFinishedNavigationActions;
}): Promise<boolean> {
  await input.navigate(input.threadId);
  if (!input.target) return false;

  const threadId = ThreadId.makeUnsafe(input.threadId);
  const { readSnapshot, target } = input;
  if (readSnapshot) {
    const snapshot = await Promise.resolve()
      .then(() => readSnapshot(threadId, target.terminalId))
      .catch(() => null);
    if (
      snapshot?.status !== "running" ||
      snapshot.threadId !== threadId ||
      snapshot.terminalId !== input.target.terminalId ||
      snapshot.runtimeGeneration !== input.target.runtimeGeneration
    )
      return false;
    input.hydrateSnapshot?.(snapshot);
  }
  const state = input.readState();
  return state.viewLiveTerminalGeneration(
    threadId,
    input.target.terminalId,
    input.target.runtimeGeneration,
  );
}

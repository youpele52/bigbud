import { ThreadId } from "@bigbud/contracts";
import type { TerminalSessionSnapshot } from "@bigbud/contracts/workspace/terminal.ts";

import { recordTerminalLaunch } from "../../lib/terminalLaunchBinding";
import { useTerminalStateStore } from "../../stores/terminal";

/** Mount a server-minted distinct pane while keeping its original pane in place. */
export function mountTerminalRecoveryReplacement(input: {
  readonly requestedTerminalId: string;
  readonly surface?: "drawer" | "panel";
  readonly snapshot: TerminalSessionSnapshot;
  readonly onReplacement?: (snapshot: TerminalSessionSnapshot) => void;
}): boolean {
  const { snapshot, requestedTerminalId } = input;
  if (snapshot.terminalId === requestedTerminalId) return false;
  if (snapshot.recoveryReplacement?.originalTerminalId !== requestedTerminalId)
    throw new Error("The terminal server returned an unexpected replacement pane.");
  const threadId = ThreadId.makeUnsafe(snapshot.threadId);
  recordTerminalLaunch(snapshot);
  const store = useTerminalStateStore.getState();
  store.setTerminalRecoveryReplacement(threadId, snapshot.terminalId, snapshot.recoveryReplacement);
  if (input.surface === "panel")
    store.ensurePanelTerminal(threadId, snapshot.terminalId, {
      open: true,
      active: true,
    });
  else
    store.ensureTerminal(threadId, snapshot.terminalId, {
      open: true,
      active: true,
      restored: true,
    });
  input.onReplacement?.(snapshot);
  return true;
}

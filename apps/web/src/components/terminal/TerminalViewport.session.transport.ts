import { ThreadId } from "@bigbud/contracts";
import type { TerminalSessionSnapshot } from "@bigbud/contracts/workspace/terminal.ts";
import { useTerminalStateStore } from "../../stores/terminal";

/** Retain only observed successful-open transport metadata for the active pane UI. */
export function recordTerminalTransportOutcome(snapshot: TerminalSessionSnapshot): void {
  const opened = snapshot.status === "running" && snapshot.pid !== null;
  const store = useTerminalStateStore.getState();
  const threadId = ThreadId.makeUnsafe(snapshot.threadId);
  store.setTerminalTransportOutcome(
    threadId,
    snapshot.terminalId,
    opened ? (snapshot.transportOutcome ?? null) : null,
  );
  store.setTerminalRecoveryReplacement(
    threadId,
    snapshot.terminalId,
    snapshot.recoveryReplacement ?? null,
  );
}

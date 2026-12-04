import type { ThreadId } from "@bigbud/contracts";

import type { TerminalStateStoreState } from "../../stores/terminal/terminal.store.types";
import type { RunningTerminalIdentity } from "./RunningTerminalList.logic";
import { terminalAgentName } from "./terminalAgentIcons";
import { resolveTerminalAgentKind } from "./terminalAgentKind.resolve";
import { openTerminalPaneLabel } from "./terminalPaneLabel";

/**
 * The name this client knows the terminal by: the user's rename, then the running agent's name,
 * then the label of the pane showing it. Null when the client knows none of them.
 */
export function identifyKnownTerminal(
  store: TerminalStateStoreState,
  threadId: ThreadId,
  terminalId: string,
): RunningTerminalIdentity | null {
  const agent = resolveTerminalAgentKind(store, threadId, terminalId);
  const rename = store.terminalLabelOverridesByThreadId[threadId]?.[terminalId]?.trim();
  if (rename) return { title: rename, agent, fixed: true };
  if (agent) return { title: terminalAgentName(agent), agent };
  const pane = openTerminalPaneLabel(store, threadId, terminalId);
  return pane ? { title: pane, agent, fixed: true } : null;
}

/** The user's rename wins, then the running agent's name, then the tab label. */
export function identifyTerminal(
  store: TerminalStateStoreState,
  threadId: ThreadId,
  terminalId: string,
): RunningTerminalIdentity {
  return identifyKnownTerminal(store, threadId, terminalId) ?? { title: "Terminal", agent: null };
}

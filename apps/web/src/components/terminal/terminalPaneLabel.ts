import type { ThreadId } from "@bigbud/contracts";
import type { TerminalStateStoreState } from "../../stores/terminal/terminal.store.types";
import { buildTerminalLabelMap } from "./terminalDisplay";

export type TerminalLabelStoreSnapshot = Pick<
  TerminalStateStoreState,
  "terminalStateByThreadId" | "panelTerminalStateByThreadId" | "terminalLabelOverridesByThreadId"
>;

/** The tab label of a terminal open in a pane of this client, or null when no pane shows it. */
export function openTerminalPaneLabel(
  store: TerminalLabelStoreSnapshot,
  threadId: ThreadId,
  terminalId: string,
): string | null {
  const overrides = store.terminalLabelOverridesByThreadId[threadId] ?? {};
  for (const surface of [store.terminalStateByThreadId, store.panelTerminalStateByThreadId]) {
    const ids = surface[threadId]?.terminalIds ?? [];
    if (ids.includes(terminalId))
      return buildTerminalLabelMap(ids, "Terminal", overrides).get(terminalId) ?? "Terminal";
  }
  return null;
}

/** The label the terminal's tab shows ("Terminal 2", or the user's rename). */
export function terminalPaneLabel(
  store: TerminalLabelStoreSnapshot,
  threadId: ThreadId,
  terminalId: string,
): string {
  return (
    openTerminalPaneLabel(store, threadId, terminalId) ??
    (store.terminalLabelOverridesByThreadId[threadId]?.[terminalId]?.trim() || "Terminal")
  );
}

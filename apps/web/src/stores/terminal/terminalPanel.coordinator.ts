import { requestRightPanel } from "../rightPanel/rightPanel.coordinator";
import { useRightPanelTabsStore } from "../rightPanel/rightPanelTabs.store";
import { useTerminalPanelStore } from "./terminalPanel.store";

export function toggleTerminalPanel() {
  const tabState = useRightPanelTabsStore.getState();
  const terminalOpen = useTerminalPanelStore.getState().open;
  const terminalActive = tabState.activeKind === "terminal" && tabState.rightPanelOpen;

  if (!terminalOpen || !terminalActive) {
    openTerminalPanel();
    return;
  }

  closeTerminalPanel();
}

/** Explicit user open: shows the panel and starts a terminal if the active thread has none. */
export function openTerminalPanel() {
  showTerminalPanel();
  useTerminalPanelStore.getState().requestTerminal();
}

/** Shows the panel without creating a terminal (e.g. revealing an existing one). */
export function showTerminalPanel() {
  requestRightPanel("terminal");
  useRightPanelTabsStore.getState().openTab("terminal");
  useTerminalPanelStore.getState().setOpen(true);
}

export function closeTerminalPanel() {
  useRightPanelTabsStore.getState().closeTab("terminal");
  requestRightPanel(useRightPanelTabsStore.getState().activeKind);
  useTerminalPanelStore.getState().setOpen(false);
}

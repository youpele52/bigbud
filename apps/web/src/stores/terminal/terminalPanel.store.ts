import { create } from "zustand";

interface TerminalPanelState {
  open: boolean;
  /**
   * One-shot request from an explicit user open (shortcut, toggle, open button): the panel
   * creates a terminal if the active thread has none. Showing the panel for any other reason
   * (thread switch, reveal, restore) never sets it, so those never create terminals.
   */
  terminalRequested: boolean;
  setOpen: (open: boolean) => void;
  requestTerminal: () => void;
  /** Clears the pending request; returns whether one was pending. */
  consumeTerminalRequest: () => boolean;
}

export const useTerminalPanelStore = create<TerminalPanelState>((set, get) => ({
  open: false,
  terminalRequested: false,
  setOpen: (open) => set(open ? { open } : { open, terminalRequested: false }),
  requestTerminal: () => set({ terminalRequested: true }),
  consumeTerminalRequest: () => {
    if (!get().terminalRequested) return false;
    set({ terminalRequested: false });
    return true;
  },
}));

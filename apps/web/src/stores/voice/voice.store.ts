import { create } from "zustand";

import type { VoiceEvent, VoiceState } from "@bigbud/contracts/voice";

interface VoiceStoreState {
  state: VoiceState | null;
  available: boolean;
  setupOpen: boolean;
  error: string | null;
  applyEvent: (event: VoiceEvent) => void;
  setState: (state: VoiceState) => void;
  setAvailable: (available: boolean) => void;
  openSetup: () => void;
  closeSetup: () => void;
  setError: (error: string | null) => void;
}

export const useVoiceStore = create<VoiceStoreState>((set) => ({
  state: null,
  available: false,
  setupOpen: false,
  error: null,
  applyEvent: (event) => {
    if (event.type === "state") set({ state: event.state, error: event.state.error });
    if (event.type === "setup") set({ setupOpen: true });
    if (event.type === "error") set({ error: event.message });
  },
  setState: (state) => set({ state, error: state.error }),
  setAvailable: (available) => set({ available }),
  openSetup: () => set({ setupOpen: true }),
  closeSetup: () => set({ setupOpen: false }),
  setError: (error) => set({ error }),
}));

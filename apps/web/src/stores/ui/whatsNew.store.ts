import type { WhatsNewNotes } from "@bigbud/shared/changelog";
import { create } from "zustand";

import { APP_VERSION } from "../../config/branding/branding.config";

/** `update` opened by itself after an update; `help` was opened from the Help menu. */
export type WhatsNewOpenedBy = "update" | "help";

/** Lets closing and other windows see the name card's draft, which lives in the card. */
export interface WhatsNewNameDraft {
  readonly hasUnsavedName: () => boolean;
  readonly saveUnsavedName: () => void;
}

export interface WhatsNewOpening {
  readonly openedBy: WhatsNewOpenedBy;
  readonly notes: WhatsNewNotes;
  readonly fromVersion: string | null;
  readonly offerName: boolean;
}

interface WhatsNewState {
  open: boolean;
  /** Kept while closing so the exit animation still renders the same notes. */
  opening: WhatsNewOpening | null;
  nameDraft: WhatsNewNameDraft | null;
  /** Read from here everywhere, so tests can act as a released version. */
  currentVersion: string;
  isDev: boolean;
  openDialog: (opening: WhatsNewOpening) => void;
  hideDialog: () => void;
  setNameDraft: (nameDraft: WhatsNewNameDraft | null) => void;
}

export const useWhatsNewStore = create<WhatsNewState>((set) => ({
  open: false,
  opening: null,
  nameDraft: null,
  currentVersion: APP_VERSION,
  isDev: import.meta.env.DEV,
  openDialog: (opening) => set((state) => (state.open ? state : { open: true, opening })),
  /** Only hides. Closing for the user goes through `closeWhatsNew`, which also records it. */
  hideDialog: () => set((state) => (state.open ? { open: false } : state)),
  setNameDraft: (nameDraft) => set({ nameDraft }),
}));

/** Tests only. */
export function resetWhatsNewStoreForTests(): void {
  useWhatsNewStore.setState(useWhatsNewStore.getInitialState(), true);
}

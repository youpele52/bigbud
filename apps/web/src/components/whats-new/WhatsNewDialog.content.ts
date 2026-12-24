import type { WhatsNewNotes } from "@bigbud/shared/changelog";

export type WhatsNewNotesLoader = () => Promise<WhatsNewNotes | null>;

/** Loaded on demand, so the release notes stay out of the startup bundle. */
export const loadWhatsNewNotes: WhatsNewNotesLoader = async () => {
  try {
    return (await import("virtual:bigbud-whats-new")).default;
  } catch (error) {
    console.warn("Unable to load the release notes:", error);
    return null;
  }
};

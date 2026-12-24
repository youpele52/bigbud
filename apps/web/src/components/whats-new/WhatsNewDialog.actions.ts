import { openLinkFromClick } from "../../lib/openLink";
import { useWhatsNewStore } from "../../stores/ui/whatsNew.store";
import { loadWhatsNewNotes, type WhatsNewNotesLoader } from "./WhatsNewDialog.content";
import { resolveWhatsNewCloseRecord } from "./WhatsNewDialog.logic";
import { writeWhatsNewRecord } from "./WhatsNewDialog.storage";

/** Every way of closing ends here: keeps a typed name, records the notes as seen, then closes. */
export function closeWhatsNew(): void {
  const { open, opening, nameDraft, currentVersion, isDev, hideDialog } =
    useWhatsNewStore.getState();
  if (!open || !opening) return;
  nameDraft?.saveUnsavedName();
  const record = resolveWhatsNewCloseRecord({
    openedBy: opening.openedBy,
    currentVersion,
    isDev,
    notesVersion: opening.notes.version,
  });
  if (record) writeWhatsNewRecord(record);
  hideDialog();
}

/** Closes first: links may open inside bigbud, where the dialog would cover them. */
export function openLinkFromWhatsNew(url: string): void {
  closeWhatsNew();
  openLinkFromClick(url);
}

/** Help → What's new?. Falls back to the website when this build has no notes. */
export async function openWhatsNewFromHelp(
  fallbackUrl: string,
  loadNotes: WhatsNewNotesLoader = loadWhatsNewNotes,
): Promise<void> {
  const notes = await loadNotes();
  if (!notes) {
    openLinkFromClick(fallbackUrl);
    return;
  }
  useWhatsNewStore
    .getState()
    .openDialog({ openedBy: "help", notes, fromVersion: null, offerName: false });
}

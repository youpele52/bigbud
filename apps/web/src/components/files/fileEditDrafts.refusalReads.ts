/**
 * Reads after a permanent save refusal (E4c; regression 4e45c7cfa7). A refusal no retry can fix
 * until the host or the file changes keeps its message and offers no Retry, whatever reads
 * land afterwards (panel refreshes, watchers, background re-reads). Only the user's own
 * "Check disk" may offer Retry again, with copy that doesn't pretend the cause went away.
 *
 * @module fileEditDrafts.refusalReads
 */
import {
  fileEditEntries,
  updateFileEditDraft,
  type DraftEntry,
  type FileEditDraft,
} from "./fileEditDrafts.state";

export const CHECKED_AFTER_REFUSAL_MESSAGE =
  "The file is unchanged on disk. If you fixed the cause on the host, retry the save; your draft is retained.";

/** The user pressed "Check disk": the next verified read of this draft may offer Retry. */
export function requestFileEditCheckDisk(key: string): void {
  const entry = fileEditEntries.get(key);
  if (entry?.permanentRefusal) entry.checkDiskRequested = true;
}

/** Forget the refusal state (a retry, a save, or an edit that leaves the error behind). */
export function clearPermanentRefusal(entry: DraftEntry): void {
  delete entry.permanentRefusal;
  delete entry.checkDiskRequested;
}

/**
 * Handles a verified read showing the unchanged base while a permanent refusal stands.
 * Returns false when no permanent refusal applies (the caller's usual rules run).
 */
export function observeReadAfterPermanentRefusal(
  entry: DraftEntry,
  verified: FileEditDraft,
): boolean {
  if (!entry.permanentRefusal || entry.draft.status !== "error") return false;
  if (!entry.checkDiskRequested) {
    // An automatic read: the refusal's message and the disabled Retry stand.
    updateFileEditDraft(entry, { ...verified, retryAllowed: false });
    return true;
  }
  clearPermanentRefusal(entry);
  updateFileEditDraft(entry, {
    ...verified,
    status: "error",
    retryAllowed: true,
    diskVerified: true,
    message: CHECKED_AFTER_REFUSAL_MESSAGE,
  });
  return true;
}

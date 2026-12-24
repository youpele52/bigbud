import * as Schema from "effect/Schema";

import { getLocalStorageItem, setLocalStorageItem } from "../../hooks/useLocalStorage";
import {
  isValidWhatsNewRecord,
  mergeWhatsNewRecord,
  type WhatsNewRecord,
} from "./WhatsNewDialog.logic";

/** Separate from client settings, which Restore defaults resets and older versions rewrite. */
export const WHATS_NEW_STORAGE_KEY = "bigbud:whats-new:v1";

const WhatsNewRecordSchema = Schema.Struct({
  lastVersion: Schema.String,
  seenNotesVersion: Schema.NullOr(Schema.String),
  nameAsked: Schema.Boolean,
});

/** Holds a record that storage refused, so the dialog cannot repeat within this page load. */
let unsavedRecord: WhatsNewRecord | null = null;

/** A missing, unreadable or invalid record is null. */
export function readWhatsNewRecord(): WhatsNewRecord | null {
  let stored: WhatsNewRecord | null = null;
  try {
    const item = getLocalStorageItem(WHATS_NEW_STORAGE_KEY, WhatsNewRecordSchema);
    stored = item && isValidWhatsNewRecord(item) ? item : null;
  } catch {
    // Unreadable storage counts as no record.
  }
  return unsavedRecord ? mergeWhatsNewRecord(stored, unsavedRecord) : stored;
}

/** The only writer. Re-reads first, so another window's newer record always survives. */
export function writeWhatsNewRecord(next: WhatsNewRecord): void {
  const record = mergeWhatsNewRecord(readWhatsNewRecord(), next);
  try {
    setLocalStorageItem(WHATS_NEW_STORAGE_KEY, record, WhatsNewRecordSchema);
    unsavedRecord = null;
  } catch (error) {
    unsavedRecord = record;
    console.warn("Unable to remember that What's new was shown:", error);
  }
}

/** Tests only. */
export function resetWhatsNewStorageForTests(): void {
  unsavedRecord = null;
}

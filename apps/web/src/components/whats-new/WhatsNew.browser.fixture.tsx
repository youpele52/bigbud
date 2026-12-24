import type { WhatsNewNotes } from "@bigbud/shared/changelog";

import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { recordWsConnectionOpened } from "../../rpc/wsConnectionState";
import { useStore } from "../../stores/main";
import { useWelcomeTourStore } from "../../stores/ui/welcomeTour.store";
import { resetWhatsNewStoreForTests, useWhatsNewStore } from "../../stores/ui/whatsNew.store";
import {
  publishDatabaseCompactionStatus,
  resetDatabaseCompactionRunState,
} from "../settings/DatabaseCompaction.runState";
import { resetWhatsNewPageLoadForTests, WhatsNewCoordinator } from "./WhatsNewCoordinator";
import { WhatsNewDialog } from "./WhatsNewDialog";
import type { WhatsNewRecord } from "./WhatsNewDialog.logic";
import { resetWhatsNewStorageForTests, WHATS_NEW_STORAGE_KEY } from "./WhatsNewDialog.storage";

export const NOTES: WhatsNewNotes = {
  version: "0.5.0",
  dateLabel: "24 December, 2026",
  highlights: [
    {
      title: "Meet bigbud voice",
      summary: "Talk through your work. Press **Tab** to insert.",
      section: {
        id: "introducing-bigbud-voice",
        title: "Introducing bigbud voice",
        markdown:
          "- **Dictate:** Speech becomes text.\n- See [the voice guide](https://bigbud.app/docs/#voice).",
      },
    },
  ],
  otherSections: [
    {
      id: "more-reliable",
      title: "More Reliable Every Day",
      markdown:
        '- Stop means stop.\n\n<b data-raw="">Raw</b>\n\n![A picture](https://example.com/a.png)\n\n[Unsafe](javascript:alert(1))',
    },
  ],
};

export const notesFor = (version: string): WhatsNewNotes => ({ ...NOTES, version });

/** Acts as a page load of a released build with everything ready for the dialog. */
export function startAsRelease(currentVersion = "0.5.0"): void {
  resetWhatsNewStoreForTests();
  resetWhatsNewStorageForTests();
  resetWhatsNewPageLoadForTests();
  useWhatsNewStore.setState({ currentVersion, isDev: false });
  useWelcomeTourStore.setState({ open: false });
  useStore.setState({ bootstrapComplete: true });
  recordWsConnectionOpened();
  resetDatabaseCompactionRunState();
  publishDatabaseCompactionStatus({ state: "idle" } as never);
}

export function WhatsNewApp({ notes = NOTES }: { notes?: WhatsNewNotes | null }) {
  return (
    <AppAtomRegistryProvider>
      <WhatsNewDialog />
      <WhatsNewCoordinator loadNotes={async () => notes} />
    </AppAtomRegistryProvider>
  );
}

export function storedRecord(): WhatsNewRecord | null {
  const raw = localStorage.getItem(WHATS_NEW_STORAGE_KEY);
  return raw === null ? null : JSON.parse(raw);
}

export function storeRecord(record: WhatsNewRecord): void {
  localStorage.setItem(WHATS_NEW_STORAGE_KEY, JSON.stringify(record));
}

/** Another window wrote the record. */
export function storeRecordElsewhere(record: WhatsNewRecord): void {
  storeRecord(record);
  window.dispatchEvent(new StorageEvent("storage", { key: WHATS_NEW_STORAGE_KEY }));
}

export const dialogElement = () => document.querySelector<HTMLElement>("[data-whats-new]");
/** Longer than the opening delay plus one overlay retry would need to show a wrong dialog. */
export const settle = (ms = 1_300) => new Promise((resolve) => setTimeout(resolve, ms));

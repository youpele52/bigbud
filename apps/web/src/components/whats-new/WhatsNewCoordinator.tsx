import type { WhatsNewNotes } from "@bigbud/shared/changelog";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { useSettings } from "../../hooks/useSettings";
import { isBoundBackendWindow } from "../../rpc/backendScope.state";
import { getWsConnectionUiState, useWsConnectionStatus } from "../../rpc/wsConnectionState";
import { useStore } from "../../stores/main";
import { useWelcomeTourStore } from "../../stores/ui/welcomeTour.store";
import { useWhatsNewStore } from "../../stores/ui/whatsNew.store";
import { useDatabaseCompactionRunState } from "../settings/DatabaseCompaction.runState";
import {
  FIRST_LAUNCH_TOUR_DELAY_MS,
  resolveFirstLaunchTourMode,
} from "../welcome-tour/WelcomeTourDialog.firstLaunch";
import { loadWhatsNewNotes, type WhatsNewNotesLoader } from "./WhatsNewDialog.content";
import {
  isWhatsNewUpToDate,
  resolveWhatsNewStart,
  shouldOfferName,
  type WhatsNewStart,
} from "./WhatsNewDialog.logic";
import {
  readWhatsNewRecord,
  WHATS_NEW_STORAGE_KEY,
  writeWhatsNewRecord,
} from "./WhatsNewDialog.storage";

/** Every modal surface in the app. The desktop sidebar shares the mobile sheet's plain slot. */
const OPEN_OVERLAY_SELECTOR = [
  '[data-slot="dialog-popup"]',
  '[data-slot="alert-dialog-popup"]',
  '[data-slot="command-dialog-popup"]',
  '[data-slot="sheet-popup"]',
  '[data-slot="sidebar"][data-mobile="true"]',
  '[role="dialog"][aria-modal="true"]',
].join(",");
const OVERLAY_RETRY_MS = 1_000;

/**
 * Fixed for the page load: finishing the welcome tour, or a remount, must not turn a new user
 * into an existing one.
 */
let existingUser: boolean | null = null;

/** Tests only: acts as a fresh page load. */
export function resetWhatsNewPageLoadForTests(): void {
  existingUser = null;
}

function resolveStart(notes: WhatsNewNotes): WhatsNewStart {
  const { currentVersion, isDev } = useWhatsNewStore.getState();
  return resolveWhatsNewStart({
    currentVersion,
    isDev,
    notesVersion: notes.version,
    record: readWhatsNewRecord(),
    isExistingUser: existingUser ?? false,
  });
}

/** Another window already closed these notes. A dialog from Help, or a typed name, stays. */
function hideIfSeenElsewhere(): void {
  const { open, opening, nameDraft, hideDialog } = useWhatsNewStore.getState();
  if (!open || opening?.openedBy !== "update" || nameDraft?.hasUnsavedName()) return;
  if (readWhatsNewRecord()?.seenNotesVersion === opening.notes.version) hideDialog();
}

function subscribeVisibility(listener: () => void): () => void {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
}
const isPageVisible = () => document.visibilityState === "visible";

/** Opens What's new once after an update, when nothing else needs the screen. */
export function WhatsNewCoordinator({
  loadNotes = loadWhatsNewNotes,
}: {
  loadNotes?: WhatsNewNotesLoader;
}) {
  const settings = useSettings();
  const bootstrapComplete = useStore((store) => store.bootstrapComplete);
  const connected = getWsConnectionUiState(useWsConnectionStatus()) === "connected";
  const tourOpen = useWelcomeTourStore((state) => state.open);
  const rebuild = useDatabaseCompactionRunState();
  const visible = useSyncExternalStore(subscribeVisibility, isPageVisible);
  const [pendingNotes, setPendingNotes] = useState<WhatsNewNotes | null>(null);
  const { greetingName, hasSeenFileAccessPrompt, hasSeenWelcomeTour } = settings;
  const isExistingUser = hasSeenFileAccessPrompt || hasSeenWelcomeTour;
  const startRef = useRef({ greetingName, isExistingUser, loadNotes });

  useEffect(() => {
    startRef.current = { greetingName, isExistingUser, loadNotes };
  });

  // Quiet records are written here, without waiting for the tour or anything else.
  useEffect(() => {
    if (isBoundBackendWindow()) return;
    existingUser ??= startRef.current.isExistingUser;
    const { currentVersion, isDev, open } = useWhatsNewStore.getState();
    if (open) {
      // Base UI only finishes closing a popup whose element exists, which is not yet true in a
      // mount effect. Closing now would leave an invisible backdrop blocking the app.
      const frame = requestAnimationFrame(hideIfSeenElsewhere);
      return () => cancelAnimationFrame(frame);
    }
    if (isDev || isWhatsNewUpToDate(readWhatsNewRecord(), currentVersion)) return;
    let cancelled = false;
    void startRef.current.loadNotes().then((notes) => {
      if (cancelled || !notes) return;
      const start = resolveStart(notes);
      if (start.kind === "record") writeWhatsNewRecord(start.record);
      if (start.kind === "show") setPendingNotes(notes);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === WHATS_NEW_STORAGE_KEY) hideIfSeenElsewhere();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const tourDue =
    resolveFirstLaunchTourMode({
      bootstrapComplete,
      hasLoadedServerConfig: true,
      hasSeenFileAccessPrompt,
      hasSeenWelcomeTour,
    }) !== null;
  const rebuildClear =
    (rebuild.status !== null || rebuild.statusUnavailable) && rebuild.status?.state !== "running";
  const ready = bootstrapComplete && connected && !tourDue && !tourOpen && rebuildClear && visible;

  useEffect(() => {
    if (!pendingNotes || !ready) return;
    let timer: ReturnType<typeof setTimeout>;
    const attempt = () => {
      // Another window, or Help, may have shown these notes while this one waited.
      const start = resolveStart(pendingNotes);
      if (start.kind !== "show") {
        setPendingNotes(null);
        return;
      }
      if (document.querySelector(OPEN_OVERLAY_SELECTOR)) {
        timer = setTimeout(attempt, OVERLAY_RETRY_MS);
        return;
      }
      useWhatsNewStore.getState().openDialog({
        openedBy: "update",
        notes: pendingNotes,
        fromVersion: start.fromVersion,
        offerName: shouldOfferName(startRef.current.greetingName, readWhatsNewRecord()),
      });
      setPendingNotes(null);
    };
    timer = setTimeout(attempt, FIRST_LAUNCH_TOUR_DELAY_MS);
    return () => clearTimeout(timer);
  }, [pendingNotes, ready]);

  return null;
}

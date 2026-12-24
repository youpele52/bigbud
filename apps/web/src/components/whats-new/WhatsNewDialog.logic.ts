import { compareReleaseVersions, resolveReleaseVersion } from "@bigbud/shared/releaseChannel";

/** What this installation or browser remembers about the dialog. */
export interface WhatsNewRecord {
  /** Newest app version that ran here. */
  readonly lastVersion: string;
  /** Changelog release already seen here; null when a build had no entry of its own. */
  readonly seenNotesVersion: string | null;
  /** The name card has had its one chance. */
  readonly nameAsked: boolean;
}

export type WhatsNewStart =
  | { readonly kind: "none" }
  | { readonly kind: "record"; readonly record: WhatsNewRecord }
  | { readonly kind: "show"; readonly fromVersion: string | null };

const NOTHING: WhatsNewStart = { kind: "none" };

/** Release number without its beta, preview or nightly suffix; null for unknown versions. */
export function releaseCore(version: string): string | null {
  return resolveReleaseVersion(version)?.version.split("-")[0] ?? null;
}

export function isValidWhatsNewRecord(record: WhatsNewRecord): boolean {
  return (
    resolveReleaseVersion(record.lastVersion) !== null &&
    (record.seenNotesVersion === null || resolveReleaseVersion(record.seenNotesVersion) !== null)
  );
}

/** True when the start check could not change anything, so the notes need not be loaded. */
export function isWhatsNewUpToDate(record: WhatsNewRecord | null, currentVersion: string): boolean {
  return (
    record !== null &&
    record.lastVersion === currentVersion &&
    record.seenNotesVersion === releaseCore(currentVersion)
  );
}

/** Decides what a start does. The first matching rule wins; `show` is recorded only on close. */
export function resolveWhatsNewStart(input: {
  readonly currentVersion: string;
  readonly isDev: boolean;
  /** Newest release in the bundled notes; null when they could not be loaded. */
  readonly notesVersion: string | null;
  readonly record: WhatsNewRecord | null;
  readonly isExistingUser: boolean;
}): WhatsNewStart {
  const { currentVersion, isDev, notesVersion, record, isExistingUser } = input;
  const core = releaseCore(currentVersion);
  if (isDev || core === null || notesVersion === null) return NOTHING;
  // A downgrade keeps the newer record, so upgrading again stays quiet.
  if (record && compareReleaseVersions(currentVersion, record.lastVersion) < 0) return NOTHING;

  const nameAsked = record?.nameAsked ?? false;
  if (notesVersion !== core) {
    const seenNotesVersion = record?.seenNotesVersion ?? null;
    return {
      kind: "record",
      record: { lastVersion: currentVersion, seenNotesVersion, nameAsked },
    };
  }
  // New users get the welcome tour; the version they installed is not an update.
  if ((!record && !isExistingUser) || record?.seenNotesVersion === notesVersion) {
    return record?.lastVersion === currentVersion
      ? NOTHING
      : {
          kind: "record",
          record: { lastVersion: currentVersion, seenNotesVersion: notesVersion, nameAsked },
        };
  }
  const fromVersion = record && record.lastVersion !== currentVersion ? record.lastVersion : null;
  return { kind: "show", fromVersion };
}

/**
 * Combines a write with what storage holds now. An older tab can neither replace a newer tab's
 * versions nor bring the name card back.
 */
export function mergeWhatsNewRecord(
  stored: WhatsNewRecord | null,
  next: WhatsNewRecord,
): WhatsNewRecord {
  if (!stored) return next;
  const nameAsked = stored.nameAsked || next.nameAsked;
  if (compareReleaseVersions(next.lastVersion, stored.lastVersion) < 0) {
    return { ...stored, nameAsked };
  }
  const keepSeen =
    stored.seenNotesVersion !== null &&
    (next.seenNotesVersion === null ||
      compareReleaseVersions(next.seenNotesVersion, stored.seenNotesVersion) < 0);
  return {
    lastVersion: next.lastVersion,
    seenNotesVersion: keepSeen ? stored.seenNotesVersion : next.seenNotesVersion,
    nameAsked,
  };
}

/** What closing should write, or null when this build must not record anything. */
export function resolveWhatsNewCloseRecord(input: {
  readonly openedBy: "update" | "help";
  readonly currentVersion: string;
  readonly isDev: boolean;
  readonly notesVersion: string;
}): WhatsNewRecord | null {
  if (input.isDev || releaseCore(input.currentVersion) !== input.notesVersion) return null;
  return {
    lastVersion: input.currentVersion,
    seenNotesVersion: input.notesVersion,
    // Only a dialog that opened after an update makes the offer, so only it can use it up.
    nameAsked: input.openedBy === "update",
  };
}

export function shouldOfferName(greetingName: string, record: WhatsNewRecord | null): boolean {
  return greetingName.trim() === "" && !record?.nameAsked;
}

export function describeWhatsNew(input: {
  readonly openedBy: "update" | "help";
  readonly currentVersion: string;
  readonly fromVersion: string | null;
  readonly notes: { readonly version: string; readonly dateLabel: string };
}): string {
  const { openedBy, currentVersion, fromVersion, notes } = input;
  if (openedBy === "help") return `Version ${notes.version} · ${notes.dateLabel}`;
  const change = fromVersion
    ? `Updated from ${fromVersion} to ${currentVersion}`
    : `Updated to ${currentVersion}`;
  return `${change} · ${notes.dateLabel}`;
}

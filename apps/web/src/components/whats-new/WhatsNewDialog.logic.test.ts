import { describe, expect, it } from "vitest";
import {
  describeWhatsNew,
  isValidWhatsNewRecord,
  isWhatsNewUpToDate,
  mergeWhatsNewRecord,
  resolveWhatsNewCloseRecord,
  resolveWhatsNewStart,
  shouldOfferName,
  type WhatsNewRecord,
} from "./WhatsNewDialog.logic";

const record = (
  lastVersion: string,
  seenNotesVersion: string | null,
  nameAsked = false,
): WhatsNewRecord => ({ lastVersion, seenNotesVersion, nameAsked });

const start = (overrides: Partial<Parameters<typeof resolveWhatsNewStart>[0]> = {}) =>
  resolveWhatsNewStart({
    currentVersion: "0.5.0",
    isDev: false,
    notesVersion: "0.5.0",
    record: null,
    isExistingUser: true,
    ...overrides,
  });

describe("resolveWhatsNewStart", () => {
  it("does nothing in dev builds, for unknown versions and without notes", () => {
    expect(start({ isDev: true })).toEqual({ kind: "none" });
    expect(start({ currentVersion: "not-a-version" })).toEqual({ kind: "none" });
    expect(start({ notesVersion: null })).toEqual({ kind: "none" });
  });

  it("shows existing users their first update without naming the old version", () => {
    expect(start()).toEqual({ kind: "show", fromVersion: null });
  });

  it("quietly records the installed version for new users, leaving the name offer open", () => {
    expect(start({ isExistingUser: false })).toEqual({
      kind: "record",
      record: record("0.5.0", "0.5.0"),
    });
  });

  it("names the previous version, also after skipped versions", () => {
    expect(start({ record: record("0.4.3", null) })).toEqual({
      kind: "show",
      fromVersion: "0.4.3",
    });
    expect(
      start({
        currentVersion: "0.7.0",
        notesVersion: "0.7.0",
        record: record("0.5.0", "0.5.0", true),
      }),
    ).toEqual({ kind: "show", fromVersion: "0.5.0" });
  });

  it("stays quiet once the notes were seen", () => {
    expect(start({ record: record("0.5.0", "0.5.0") })).toEqual({ kind: "none" });
  });

  it("shows one release's notes once across betas and the stable build", () => {
    const seen = record("0.5.0-beta.1", "0.5.0", true);
    for (const currentVersion of ["0.5.0-beta.2", "0.5.0"]) {
      expect(start({ currentVersion, record: seen })).toEqual({
        kind: "record",
        record: record(currentVersion, "0.5.0", true),
      });
    }
  });

  it("shows notes that were added after an earlier beta of the same release", () => {
    const quiet = start({ currentVersion: "0.5.0-beta.1", notesVersion: "0.4.3" });
    expect(quiet).toEqual({ kind: "record", record: record("0.5.0-beta.1", null) });
    expect(start({ currentVersion: "0.5.0-beta.2", record: record("0.5.0-beta.1", null) })).toEqual(
      { kind: "show", fromVersion: "0.5.0-beta.1" },
    );
  });

  it("keeps what was seen when a release has no entry", () => {
    expect(start({ currentVersion: "0.5.1", record: record("0.5.0", "0.5.0", true) })).toEqual({
      kind: "record",
      record: record("0.5.1", "0.5.0", true),
    });
  });

  it("stays quiet after a downgrade and when upgrading again", () => {
    const seen = record("0.5.0", "0.5.0");
    expect(start({ currentVersion: "0.4.3", notesVersion: "0.4.3", record: seen })).toEqual({
      kind: "none",
    });
    expect(start({ record: seen })).toEqual({ kind: "none" });
  });
});

describe("What's new record", () => {
  it("never lets an older tab replace newer versions, but keeps that the name was asked", () => {
    expect(
      mergeWhatsNewRecord(record("0.6.0-beta.1", null), record("0.5.0", "0.5.0", true)),
    ).toEqual(record("0.6.0-beta.1", null, true));
  });

  it("never clears the name offer or an already seen release", () => {
    expect(mergeWhatsNewRecord(record("0.5.0", "0.5.0", true), record("0.6.0", null))).toEqual(
      record("0.6.0", "0.5.0", true),
    );
  });

  it("rejects versions bigbud never released", () => {
    expect(isValidWhatsNewRecord(record("0.5.0", null))).toBe(true);
    expect(isValidWhatsNewRecord(record("latest", null))).toBe(false);
    expect(isValidWhatsNewRecord(record("0.5.0", "x"))).toBe(false);
  });

  it("skips loading the notes only when nothing could change", () => {
    expect(isWhatsNewUpToDate(record("0.5.0-beta.1", "0.5.0"), "0.5.0-beta.1")).toBe(true);
    expect(isWhatsNewUpToDate(record("0.5.0", null), "0.5.0")).toBe(false);
    expect(isWhatsNewUpToDate(record("0.4.3", "0.4.3"), "0.5.0")).toBe(false);
    expect(isWhatsNewUpToDate(null, "0.5.0")).toBe(false);
  });

  it("records a close only for this release, and uses up the name offer only after an update", () => {
    const close = {
      openedBy: "update",
      currentVersion: "0.5.0",
      isDev: false,
      notesVersion: "0.5.0",
    } as const;
    expect(resolveWhatsNewCloseRecord(close)).toEqual(record("0.5.0", "0.5.0", true));
    expect(resolveWhatsNewCloseRecord({ ...close, openedBy: "help" })).toEqual(
      record("0.5.0", "0.5.0"),
    );
    expect(resolveWhatsNewCloseRecord({ ...close, isDev: true })).toBeNull();
    expect(resolveWhatsNewCloseRecord({ ...close, notesVersion: "0.4.3" })).toBeNull();
  });
});

describe("What's new copy", () => {
  const notes = { version: "0.5.0", dateLabel: "24 December, 2026" };
  const base = { currentVersion: "0.5.0", notes } as const;

  it("describes a known update, an unknown one and Help", () => {
    expect(describeWhatsNew({ ...base, openedBy: "update", fromVersion: "0.4.3" })).toBe(
      "Updated from 0.4.3 to 0.5.0 · 24 December, 2026",
    );
    expect(describeWhatsNew({ ...base, openedBy: "update", fromVersion: null })).toBe(
      "Updated to 0.5.0 · 24 December, 2026",
    );
    expect(
      describeWhatsNew({ ...base, currentVersion: "0.1.613", openedBy: "help", fromVersion: null }),
    ).toBe("Version 0.5.0 · 24 December, 2026");
  });

  it("offers the name card only without a name and only once", () => {
    expect(shouldOfferName("", null)).toBe(true);
    expect(shouldOfferName("Ada", null)).toBe(false);
    expect(shouldOfferName("", record("0.5.0", "0.5.0", true))).toBe(false);
  });
});

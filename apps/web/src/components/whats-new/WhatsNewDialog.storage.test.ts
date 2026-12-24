import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => ({ items: new Map<string, string>(), refuse: false }));
vi.mock("../../hooks/useLocalStorage", () => ({
  getLocalStorageItem: (key: string) => {
    const raw = storage.items.get(key);
    return raw === undefined ? null : JSON.parse(raw);
  },
  setLocalStorageItem: (key: string, value: unknown) => {
    if (storage.refuse) throw new Error("Storage is full.");
    storage.items.set(key, JSON.stringify(value));
  },
}));

import {
  readWhatsNewRecord,
  resetWhatsNewStorageForTests,
  WHATS_NEW_STORAGE_KEY,
  writeWhatsNewRecord,
} from "./WhatsNewDialog.storage";

const seen = { lastVersion: "0.5.0", seenNotesVersion: "0.5.0", nameAsked: true };

describe("What's new storage", () => {
  beforeEach(() => {
    storage.items.clear();
    storage.refuse = false;
    resetWhatsNewStorageForTests();
  });
  afterEach(() => vi.restoreAllMocks());

  it("treats a missing, broken or invalid record as none", () => {
    expect(readWhatsNewRecord()).toBeNull();
    storage.items.set(WHATS_NEW_STORAGE_KEY, "{");
    expect(readWhatsNewRecord()).toBeNull();
    storage.items.set(WHATS_NEW_STORAGE_KEY, JSON.stringify({ ...seen, lastVersion: "latest" }));
    expect(readWhatsNewRecord()).toBeNull();
  });

  it("re-reads before writing, so a newer tab's record survives", () => {
    const newer = { lastVersion: "0.6.0-beta.1", seenNotesVersion: null, nameAsked: false };
    storage.items.set(WHATS_NEW_STORAGE_KEY, JSON.stringify(newer));
    writeWhatsNewRecord(seen);
    expect(readWhatsNewRecord()).toEqual({ ...newer, nameAsked: true });
  });

  it("quiet writes keep the used-up name offer", () => {
    writeWhatsNewRecord(seen);
    writeWhatsNewRecord({ lastVersion: "0.5.1", seenNotesVersion: null, nameAsked: false });
    expect(readWhatsNewRecord()).toEqual({ ...seen, lastVersion: "0.5.1" });
  });

  it("remembers a refused write for this page load and saves it with the next one", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    storage.refuse = true;
    writeWhatsNewRecord(seen);
    expect(readWhatsNewRecord()).toEqual(seen);
    expect(storage.items.size).toBe(0);
    storage.refuse = false;
    writeWhatsNewRecord({ ...seen, nameAsked: false });
    expect(JSON.parse(storage.items.get(WHATS_NEW_STORAGE_KEY)!)).toEqual(seen);
  });
});

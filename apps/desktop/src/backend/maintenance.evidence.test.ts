import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createMaintenanceEvidenceStore, type EvidenceCrypto } from "./maintenance.evidence";

const roots: string[] = [];
function makeStore(
  options: { available?: boolean; backend?: string; decryptFails?: boolean } = {},
) {
  const fixtureRoot = mkdtempSync(join(tmpdir(), "bigbud-maint-evidence-"));
  roots.push(fixtureRoot);
  const root = join(fixtureRoot, "backend-state");
  const revocationRoot = join(fixtureRoot, "desktop-private");
  let now = 1_000_000;
  const crypto: EvidenceCrypto = {
    isEncryptionAvailable: () => options.available ?? true,
    getSelectedStorageBackend: () => options.backend ?? "gnome_libsecret",
    encryptString: (value) => Buffer.from(`ciphertext:${Buffer.from(value).toString("base64")}`),
    decryptString: (value) => {
      if (options.decryptFails) throw new Error("transient keychain read failure");
      const text = value.toString();
      if (!text.startsWith("ciphertext:")) throw new Error("invalid ciphertext");
      return Buffer.from(text.slice("ciphertext:".length), "base64").toString("utf8");
    },
  };
  return {
    root,
    fixtureRoot,
    revocationRoot,
    crypto,
    store: createMaintenanceEvidenceStore(root, crypto, revocationRoot, () => now, "linux"),
    advance: (ms: number) => (now += ms),
  };
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("maintenance evidence storage", () => {
  it("encrypts immutable records and refuses Linux basic_text storage", () => {
    const { root, store } = makeStore();
    const record = {
      incidentId: "incident-1",
      ownerId: "profile-1",
      capturedAt: 1_000_000,
      closedAt: null,
      json: "unique diagnostic text",
    };
    store.put(record);
    const file = readdirSync(join(root, "maintenance", "evidence"))[0]!;
    expect(readFileSync(join(root, "maintenance", "evidence", file), "utf8")).not.toContain(
      record.json,
    );
    expect(store.get(record.ownerId, record.incidentId)).toEqual(record);
    const envelope = JSON.parse(readFileSync(join(root, "maintenance", "evidence", file), "utf8"));
    expect(envelope).toMatchObject({ version: 1 });
    expect(envelope.wrappedKey).not.toContain(record.json);
    expect(envelope.ciphertext).not.toContain(record.json);
    expect(() => store.put({ ...record, json: "changed" })).toThrow(/immutable/);
    const weak = makeStore({ backend: "basic_text" });
    expect(() => weak.store.put(record)).toThrow(/secure Linux keyring/);
  });

  it("does not delete evidence when decryption temporarily fails", async () => {
    const first = makeStore();
    const record = {
      incidentId: "incident-2",
      ownerId: "profile-1",
      capturedAt: 1_000_000,
      closedAt: null,
      json: "keep me",
    };
    first.store.put(record);
    const directory = join(first.root, "maintenance", "evidence");
    const file = readdirSync(directory)[0]!;
    const failure = createMaintenanceEvidenceStore(
      first.root,
      {
        isEncryptionAvailable: () => true,
        getSelectedStorageBackend: () => "gnome_libsecret",
        encryptString: (value) => Buffer.from(value),
        decryptString: () => {
          throw new Error("keychain locked");
        },
      },
      first.revocationRoot,
      () => 1_000_001,
      "linux",
    );
    await expect(failure.purge()).resolves.toBeUndefined();
    expect(readdirSync(directory)).toContain(file);
  });

  it("keeps closed evidence revoked after backend and database restoration", () => {
    const first = makeStore();
    const record = {
      incidentId: "incident-restore",
      ownerId: "profile-restore",
      capturedAt: 1_000_000,
      closedAt: null,
      json: "closed diagnostic text",
    };
    first.store.put(record);
    const evidenceDirectory = join(first.root, "maintenance", "evidence");
    const filename = readdirSync(evidenceDirectory)[0]!;
    const oldCiphertext = readFileSync(join(evidenceDirectory, filename));
    first.advance(1);
    expect(first.store.close(record.ownerId, record.incidentId, 1_000_001)).toBe(true);
    const closedFile = join(evidenceDirectory, filename);
    const lockedKeychain = createMaintenanceEvidenceStore(
      first.root,
      {
        ...first.crypto,
        decryptString: () => {
          throw new Error("keychain locked");
        },
      },
      first.revocationRoot,
      () => 1_000_002,
      "linux",
    );
    expect(lockedKeychain.get(record.ownerId, record.incidentId)).toBeNull();
    expect(readdirSync(evidenceDirectory)).toContain(filename);
    expect(readFileSync(closedFile)).not.toEqual(Buffer.alloc(0));
    expect(first.store.get(record.ownerId, record.incidentId)).toBeNull();
    expect(readdirSync(evidenceDirectory)).not.toContain(filename);

    const restoredRoot = join(first.fixtureRoot, "restored-backend-state");
    const restoredEvidence = join(restoredRoot, "maintenance", "evidence");
    mkdirSync(restoredEvidence, { recursive: true });
    writeFileSync(join(restoredEvidence, filename), oldCiphertext, { mode: 0o600 });
    const restored = createMaintenanceEvidenceStore(
      restoredRoot,
      first.crypto,
      first.revocationRoot,
      () => 1_000_002,
      "linux",
    );
    expect(restored.get(record.ownerId, record.incidentId)).toBeNull();
    expect(readdirSync(restoredEvidence)).toEqual([]);
    expect(() => restored.put(record)).toThrow(/revoked/);

    const missingLedgerRoot = join(first.fixtureRoot, "missing-ledger-backend");
    const missingLedgerEvidence = join(missingLedgerRoot, "maintenance", "evidence");
    mkdirSync(missingLedgerEvidence, { recursive: true });
    writeFileSync(join(missingLedgerEvidence, filename), oldCiphertext, { mode: 0o600 });
    const missingLedger = createMaintenanceEvidenceStore(
      missingLedgerRoot,
      first.crypto,
      join(first.fixtureRoot, "missing-desktop-private"),
      () => 1_000_002,
      "linux",
    );
    expect(() => missingLedger.get(record.ownerId, record.incidentId)).toThrow(
      /ledger is unavailable/,
    );
    expect(readdirSync(missingLedgerEvidence)).toContain(filename);
  });

  it("expires evidence from capture time and fails closed without encryption", () => {
    const { root, store, advance } = makeStore();
    store.put({
      incidentId: "incident-3",
      ownerId: "profile-1",
      capturedAt: 1_000_000,
      closedAt: null,
      json: "expired",
    });
    const directory = join(root, "maintenance", "evidence");
    const file = readdirSync(directory)[0]!;
    const restoredBackup = readFileSync(join(directory, file));
    advance(30 * 24 * 60 * 60 * 1000);
    expect(store.get("profile-1", "incident-3")).toBeNull();
    expect(readdirSync(directory)).not.toContain(file);
    writeFileSync(join(directory, file), restoredBackup, { mode: 0o600 });
    expect(store.get("profile-1", "incident-3")).toBeNull();
    expect(readdirSync(directory)).not.toContain(file);
    const unavailable = makeStore({ available: false });
    expect(() =>
      unavailable.store.put({
        incidentId: "incident-4",
        ownerId: "profile-1",
        capturedAt: 1_000_000,
        closedAt: null,
        json: "secret",
      }),
    ).toThrow(/unavailable/);
  });

  // Hundreds of real file writes: a busy disk needs more than the default 5 seconds.
  it("keeps at most 100 closed records per owner", { timeout: 30_000 }, async () => {
    const { root, store } = makeStore();
    for (let index = 0; index < 101; index++) {
      store.put({
        incidentId: `incident-${index}`,
        ownerId: "profile-1",
        capturedAt: 1_000,
        closedAt: null,
        json: `evidence-${index}`,
      });
      expect(store.close("profile-1", `incident-${index}`, 1_000 + index)).toBe(true);
    }
    await store.purge();
    const directory = join(root, "maintenance", "evidence");
    expect(readdirSync(directory)).toHaveLength(100);
    expect(store.get("profile-1", "incident-0")).toBeNull();
    expect(store.get("profile-1", "incident-100")).toBeNull();
  });

  it("rejects caller-controlled path identities before touching the store", () => {
    const { root, store } = makeStore();
    expect(() =>
      store.put({
        incidentId: "../outside",
        ownerId: "profile-1",
        capturedAt: 1_000_000,
        closedAt: null,
        json: "x",
      }),
    ).toThrow(/invalid or expired/);
    expect(readdirSync(join(root, "maintenance", "evidence"))).toEqual([]);
  });
});

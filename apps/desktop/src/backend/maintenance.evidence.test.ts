import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createMaintenanceEvidenceStore, type EvidenceCrypto } from "./maintenance.evidence";

const roots: string[] = [];
function makeStore(
  options: { available?: boolean; backend?: string; decryptFails?: boolean } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "bigbud-maint-evidence-"));
  roots.push(root);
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
    store: createMaintenanceEvidenceStore(root, crypto, () => now, "linux"),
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
    expect(() => store.put({ ...record, json: "changed" })).toThrow(/immutable/);
    const weak = makeStore({ backend: "basic_text" });
    expect(() => weak.store.put(record)).toThrow(/secure Linux keyring/);
  });

  it("does not delete evidence when decryption temporarily fails", () => {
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
      () => 1_000_001,
      "linux",
    );
    expect(() => failure.purge()).not.toThrow();
    expect(readdirSync(directory)).toContain(file);
  });

  it("expires evidence from capture time and fails closed without encryption", () => {
    const { store, advance } = makeStore();
    store.put({
      incidentId: "incident-3",
      ownerId: "profile-1",
      capturedAt: 1_000_000,
      closedAt: null,
      json: "expired",
    });
    advance(30 * 24 * 60 * 60 * 1000);
    expect(store.get("profile-1", "incident-3")).toBeNull();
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

  it("keeps at most 100 closed records per owner", () => {
    const { store } = makeStore();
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
    expect(store.get("profile-1", "incident-0")).toBeNull();
    expect(store.get("profile-1", "incident-100")?.json).toBe("evidence-100");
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

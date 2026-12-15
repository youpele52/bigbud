import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import {
  mkdirSync,
  chmodSync,
  readdirSync,
  lstatSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export const MAX_EVIDENCE_BYTES = 1_048_576;
export const EVIDENCE_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_CLOSED_EVIDENCE_PER_OWNER = 100;

export interface EvidenceRecord {
  readonly incidentId: string;
  readonly ownerId: string;
  readonly capturedAt: number;
  readonly closedAt: number | null;
  readonly json: string;
}

export interface EvidenceCrypto {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
  getSelectedStorageBackend?(): string;
}

const identity = (value: string) => /^[a-zA-Z0-9._:-]{1,256}$/.test(value);
const filenameFor = (ownerId: string, incidentId: string) =>
  `${createHash("sha256").update(`${ownerId}\n${incidentId}`).digest("hex")}.evidence`;

export function createMaintenanceEvidenceStore(
  root: string,
  crypto: EvidenceCrypto,
  now = Date.now,
  platform = process.platform,
) {
  const directory = join(root, "maintenance", "evidence");
  const ensureAvailable = () => {
    if (!crypto.isEncryptionAvailable())
      throw new Error("Encrypted maintenance evidence is unavailable.");
    if (platform === "linux") {
      const backend = crypto.getSelectedStorageBackend?.();
      if (
        backend !== "gnome_libsecret" &&
        backend !== "kwallet" &&
        backend !== "kwallet5" &&
        backend !== "kwallet6"
      )
        throw new Error("A secure Linux keyring is required for maintenance evidence.");
    }
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const info = lstatSync(directory);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error("Invalid evidence storage directory.");
    chmodSync(directory, 0o700);
  };
  const read = (filename: string): EvidenceRecord => {
    const path = join(directory, filename);
    const info = lstatSync(path);
    if (
      !info.isFile() ||
      info.isSymbolicLink() ||
      info.size > Math.ceil((MAX_EVIDENCE_BYTES * 4) / 3) + 32_768
    )
      throw new Error("Invalid encrypted evidence record.");
    const envelope: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (
      !isRecord(envelope) ||
      envelope.version !== 1 ||
      typeof envelope.wrappedKey !== "string" ||
      typeof envelope.iv !== "string" ||
      typeof envelope.tag !== "string" ||
      typeof envelope.ciphertext !== "string"
    )
      throw new Error("Malformed encrypted evidence envelope.");
    const key = Buffer.from(
      crypto.decryptString(Buffer.from(envelope.wrappedKey, "base64")),
      "base64",
    );
    const iv = Buffer.from(envelope.iv, "base64");
    const tag = Buffer.from(envelope.tag, "base64");
    if (key.length !== 32 || iv.length !== 12 || tag.length !== 16)
      throw new Error("Invalid encrypted evidence key.");
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from(filename));
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
    const value: unknown = JSON.parse(decrypted);
    if (
      !isRecord(value) ||
      typeof value.incidentId !== "string" ||
      typeof value.ownerId !== "string" ||
      typeof value.capturedAt !== "number" ||
      !(value.closedAt === null || typeof value.closedAt === "number") ||
      typeof value.json !== "string"
    )
      throw new Error("Malformed encrypted evidence record.");
    return {
      incidentId: value.incidentId,
      ownerId: value.ownerId,
      capturedAt: value.capturedAt,
      closedAt: value.closedAt,
      json: value.json,
    };
  };
  const valid = (record: EvidenceRecord) =>
    identity(record.incidentId) &&
    identity(record.ownerId) &&
    Number.isSafeInteger(record.capturedAt) &&
    (record.closedAt === null || Number.isSafeInteger(record.closedAt)) &&
    typeof record.json === "string" &&
    Buffer.byteLength(record.json, "utf8") <= MAX_EVIDENCE_BYTES;
  const encrypt = (record: EvidenceRecord, filename: string) => {
    const key = randomBytes(32);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(filename));
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(record), "utf8"),
      cipher.final(),
    ]);
    return Buffer.from(
      JSON.stringify({
        version: 1,
        wrappedKey: crypto.encryptString(key.toString("base64")).toString("base64"),
        iv: iv.toString("base64"),
        tag: cipher.getAuthTag().toString("base64"),
        ciphertext: ciphertext.toString("base64"),
      }),
    );
  };
  const purge = (ownerId?: string) => {
    const currentTime = now();
    const records: { filename: string; record: EvidenceRecord }[] = [];
    for (const filename of readdirSync(directory)) {
      if (!filename.endsWith(".evidence")) continue;
      try {
        const record = read(filename);
        if (!valid(record) || (ownerId && record.ownerId !== ownerId)) continue;
        if (record.capturedAt + EVIDENCE_LIFETIME_MS <= currentTime)
          unlinkSync(join(directory, filename));
        else records.push({ filename, record });
      } catch {
        // A keychain failure or corrupt ciphertext must never cause evidence deletion.
      }
    }
    const byOwner = new Map<string, typeof records>();
    for (const entry of records) {
      if (entry.record.closedAt === null) continue;
      const group = byOwner.get(entry.record.ownerId) ?? [];
      group.push(entry);
      byOwner.set(entry.record.ownerId, group);
    }
    for (const group of byOwner.values()) {
      const oldest = group.toSorted((a, b) => a.record.closedAt! - b.record.closedAt!);
      for (const entry of oldest.slice(
        0,
        Math.max(oldest.length - MAX_CLOSED_EVIDENCE_PER_OWNER, 0),
      ))
        unlinkSync(join(directory, entry.filename));
    }
  };
  return {
    put(record: EvidenceRecord) {
      ensureAvailable();
      if (
        !valid(record) ||
        record.closedAt !== null ||
        record.capturedAt > now() ||
        record.capturedAt + EVIDENCE_LIFETIME_MS <= now()
      )
        throw new Error("Maintenance evidence is invalid or expired.");
      const filename = filenameFor(record.ownerId, record.incidentId);
      const path = join(directory, filename);
      if (lstatSync(path, { throwIfNoEntry: false })) {
        const existing = read(filename);
        if (
          existing.ownerId !== record.ownerId ||
          existing.incidentId !== record.incidentId ||
          existing.json !== record.json ||
          existing.capturedAt !== record.capturedAt
        )
          throw new Error("Incident evidence is immutable.");
        return;
      }
      const encrypted = encrypt(record, filename);
      const temp = join(directory, `.${randomUUID()}.tmp`);
      try {
        writeFileSync(temp, encrypted, { mode: 0o600, flag: "wx", flush: true });
        renameSync(temp, path);
      } finally {
        if (lstatSync(temp, { throwIfNoEntry: false })) unlinkSync(temp);
      }
    },
    get(ownerId: string, incidentId: string): EvidenceRecord | null {
      ensureAvailable();
      if (!identity(ownerId) || !identity(incidentId)) return null;
      const filename = filenameFor(ownerId, incidentId);
      if (!lstatSync(join(directory, filename), { throwIfNoEntry: false })) return null;
      const record = read(filename);
      if (record.capturedAt > now() || record.capturedAt + EVIDENCE_LIFETIME_MS <= now())
        return null;
      return valid(record) && record.ownerId === ownerId && record.incidentId === incidentId
        ? record
        : null;
    },
    close(ownerId: string, incidentId: string, closedAt: number) {
      const record = this.get(ownerId, incidentId);
      if (
        !record ||
        !Number.isSafeInteger(closedAt) ||
        closedAt < record.capturedAt ||
        closedAt > now()
      )
        return false;
      if (record.closedAt !== null) return true;
      const replacement = { ...record, closedAt };
      const filename = filenameFor(ownerId, incidentId);
      const encrypted = encrypt(replacement, filename);
      const path = join(directory, filename);
      const temp = join(directory, `.${randomUUID()}.tmp`);
      try {
        writeFileSync(temp, encrypted, { mode: 0o600, flag: "wx", flush: true });
        renameSync(temp, path);
      } finally {
        if (lstatSync(temp, { throwIfNoEntry: false })) unlinkSync(temp);
      }
      purge(ownerId);
      return true;
    },
    purge(ownerId?: string) {
      ensureAvailable();
      if (ownerId && !identity(ownerId)) return;
      purge(ownerId);
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

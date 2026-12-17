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
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { createMaintenanceEvidenceRevocationLedger } from "./maintenance.evidence.revocation";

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
function decodeBase64(value: string, minimum: number, maximum: number) {
  if (
    value.length > Math.ceil((maximum * 4) / 3) + 4 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  )
    throw new Error("Invalid encrypted evidence encoding.");
  const decoded = Buffer.from(value, "base64");
  if (decoded.length < minimum || decoded.length > maximum || decoded.toString("base64") !== value)
    throw new Error("Invalid encrypted evidence encoding.");
  return decoded;
}
const filenameFor = (ownerId: string, incidentId: string) =>
  `${createHash("sha256").update(`${ownerId}\n${incidentId}`).digest("hex")}.evidence`;

export function createMaintenanceEvidenceStore(
  root: string,
  crypto: EvidenceCrypto,
  revocationRoot: string,
  now = Date.now,
  platform = process.platform,
) {
  const directory = join(root, "maintenance", "evidence");
  const privateRoot = resolve(revocationRoot, "maintenance-evidence-revocations");
  const stateRoot = resolve(root);
  const privateFromState = relative(stateRoot, privateRoot);
  const stateFromPrivate = relative(privateRoot, stateRoot);
  if (
    !isAbsolute(root) ||
    !isAbsolute(revocationRoot) ||
    privateFromState === "" ||
    (!privateFromState.startsWith(`..${sep}`) && privateFromState !== "..") ||
    stateFromPrivate === "" ||
    (!stateFromPrivate.startsWith(`..${sep}`) && stateFromPrivate !== "..")
  )
    throw new Error("Maintenance evidence revocation storage must be independent.");
  const revocations = createMaintenanceEvidenceRevocationLedger(revocationRoot, () =>
    readdirSync(directory, { withFileTypes: true }).some(
      (entry) => entry.isFile() && entry.name.endsWith(".evidence"),
    ),
  );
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
    const wrappedKey = decodeBase64(envelope.wrappedKey, 1, 4096);
    const iv = decodeBase64(envelope.iv, 12, 12);
    const tag = decodeBase64(envelope.tag, 16, 16);
    const ciphertext = decodeBase64(envelope.ciphertext, 1, MAX_EVIDENCE_BYTES + 4096);
    const key = decodeBase64(crypto.decryptString(wrappedKey), 32, 32);
    let decrypted: string;
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAAD(Buffer.from(filename));
      decipher.setAuthTag(tag);
      decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    } finally {
      key.fill(0);
    }
    const value: unknown = JSON.parse(decrypted);
    if (
      !isRecord(value) ||
      typeof value.incidentId !== "string" ||
      typeof value.ownerId !== "string" ||
      typeof value.capturedAt !== "number" ||
      !Number.isSafeInteger(value.capturedAt) ||
      !(
        value.closedAt === null ||
        (typeof value.closedAt === "number" && Number.isSafeInteger(value.closedAt))
      ) ||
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
    (record.closedAt === null ||
      (Number.isSafeInteger(record.closedAt) && record.closedAt >= record.capturedAt)) &&
    typeof record.json === "string" &&
    Buffer.byteLength(record.json, "utf8") <= MAX_EVIDENCE_BYTES;
  const encrypt = (record: EvidenceRecord, filename: string) => {
    const key = randomBytes(32);
    try {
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
    } finally {
      key.fill(0);
    }
  };
  const purgeRecords = async (ownerId?: string) => {
    const currentTime = now();
    const records: { filename: string; record: EvidenceRecord }[] = [];
    const files = readdirSync(directory).filter((filename) => filename.endsWith(".evidence"));
    for (let index = 0; index < files.length; index++) {
      if (index > 0) await new Promise<void>((resolve) => setImmediate(resolve));
      const filename = files[index]!;
      try {
        const record = read(filename);
        if (!valid(record) || (ownerId && record.ownerId !== ownerId)) continue;
        if (record.closedAt !== null) revocations.revoke(filename);
        if (record.capturedAt + EVIDENCE_LIFETIME_MS <= currentTime) {
          revocations.revoke(filename);
          unlinkSync(join(directory, filename));
        } else records.push({ filename, record });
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
      const oldest = group.toSorted(
        (a, b) => a.record.closedAt! - b.record.closedAt! || a.filename.localeCompare(b.filename),
      );
      for (const entry of oldest.slice(
        0,
        Math.max(oldest.length - MAX_CLOSED_EVIDENCE_PER_OWNER, 0),
      ))
        unlinkSync(join(directory, entry.filename));
    }
  };
  let purgePromise: Promise<void> | undefined;
  let purgeAgainAll = false;
  const purgeAgainOwners = new Set<string>();
  const purge = (ownerId?: string) => {
    if (purgePromise) {
      if (ownerId) purgeAgainOwners.add(ownerId);
      else purgeAgainAll = true;
      return purgePromise;
    }
    purgePromise = (async () => {
      let scope = ownerId;
      while (true) {
        await purgeRecords(scope);
        if (purgeAgainAll) {
          purgeAgainAll = false;
          purgeAgainOwners.clear();
          scope = undefined;
          continue;
        }
        const [nextOwner] = purgeAgainOwners;
        if (nextOwner) {
          purgeAgainOwners.delete(nextOwner);
          scope = nextOwner;
          continue;
        }
        break;
      }
    })().finally(() => {
      purgePromise = undefined;
    });
    return purgePromise;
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
      if (revocations.isRevoked(filename)) throw new Error("Maintenance evidence is revoked.");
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
      const path = join(directory, filename);
      if (revocations.isRevoked(filename)) {
        try {
          if (lstatSync(path, { throwIfNoEntry: false })) {
            read(filename);
            unlinkSync(path);
          }
        } catch {
          // Keep locked, corrupt or inaccessible evidence; the tombstone still blocks reads.
        }
        return null;
      }
      if (!lstatSync(path, { throwIfNoEntry: false })) return null;
      const record = read(filename);
      if (record.closedAt !== null) {
        revocations.revoke(filename);
        return null;
      }
      if (record.capturedAt > now()) return null;
      if (record.capturedAt + EVIDENCE_LIFETIME_MS <= now()) {
        revocations.revoke(filename);
        try {
          unlinkSync(path);
        } catch {
          // Expired evidence remains inaccessible even when physical cleanup is unavailable.
        }
        return null;
      }
      return valid(record) && record.ownerId === ownerId && record.incidentId === incidentId
        ? record
        : null;
    },
    close(ownerId: string, incidentId: string, closedAt: number) {
      if (!identity(ownerId) || !identity(incidentId)) return false;
      const filename = filenameFor(ownerId, incidentId);
      const record = this.get(ownerId, incidentId);
      if (!record) return revocations.isRevoked(filename);
      if (!Number.isSafeInteger(closedAt) || closedAt < record.capturedAt || closedAt > now())
        return false;
      const replacement = { ...record, closedAt };
      revocations.revoke(filename);
      const encrypted = encrypt(replacement, filename);
      const path = join(directory, filename);
      const temp = join(directory, `.${randomUUID()}.tmp`);
      try {
        writeFileSync(temp, encrypted, { mode: 0o600, flag: "wx", flush: true });
        renameSync(temp, path);
      } finally {
        if (lstatSync(temp, { throwIfNoEntry: false })) unlinkSync(temp);
      }
      void purge(ownerId).catch(() => undefined);
      return true;
    },
    purge(ownerId?: string) {
      ensureAvailable();
      if (ownerId && !identity(ownerId)) return Promise.resolve();
      return purge(ownerId);
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

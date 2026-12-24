import { randomUUID } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const MAX_REVOKED_EVIDENCE = 10_000;
const MAX_LEDGER_BYTES = 1_000_000;

interface RevocationLedger {
  readonly version: 1;
  readonly blocked: boolean;
  readonly entries: readonly string[];
}

const unavailable = () => new Error("Maintenance evidence revocation ledger is unavailable.");

export function createMaintenanceEvidenceRevocationLedger(
  storageRoot: string,
  hasEvidence: () => boolean,
) {
  const directory = join(storageRoot, "maintenance-evidence-revocations");
  const filename = join(directory, "revoked.json");

  const ensureDirectory = () => {
    const existing = lstatSync(directory, { throwIfNoEntry: false });
    if (!existing) {
      if (hasEvidence()) throw unavailable();
      mkdirSync(directory, { recursive: true, mode: 0o700 });
    }
    const info = lstatSync(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw unavailable();
    chmodSync(directory, 0o700);
    return !existing;
  };

  const read = (): RevocationLedger => {
    const created = ensureDirectory();
    const info = lstatSync(filename, { throwIfNoEntry: false });
    if (!info) {
      if (!created || hasEvidence()) throw unavailable();
      const initial: RevocationLedger = { version: 1, blocked: false, entries: [] };
      write(initial);
      return initial;
    }
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_LEDGER_BYTES)
      throw unavailable();
    let value: unknown;
    try {
      value = JSON.parse(readFileSync(filename, "utf8"));
    } catch {
      throw unavailable();
    }
    if (
      !isRecord(value) ||
      value.version !== 1 ||
      typeof value.blocked !== "boolean" ||
      !Array.isArray(value.entries) ||
      value.entries.length > MAX_REVOKED_EVIDENCE ||
      value.entries.some((entry) => typeof entry !== "string" || !/^[a-f0-9]{64}$/.test(entry)) ||
      new Set(value.entries).size !== value.entries.length
    )
      throw unavailable();
    return { version: 1, blocked: value.blocked, entries: value.entries as string[] };
  };

  const write = (value: RevocationLedger) => {
    const temp = join(directory, `.${randomUUID()}.tmp`);
    try {
      writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: "wx", flush: true });
      renameSync(temp, filename);
    } finally {
      if (lstatSync(temp, { throwIfNoEntry: false })) unlinkSync(temp);
    }
  };

  const knownFilename = (evidenceFilename: string) => {
    if (!/^[a-f0-9]{64}\.evidence$/.test(evidenceFilename)) throw unavailable();
    return evidenceFilename.slice(0, -".evidence".length);
  };

  return {
    isRevoked(evidenceFilename: string) {
      const entry = knownFilename(evidenceFilename);
      const ledger = read();
      if (ledger.blocked) throw unavailable();
      return ledger.entries.includes(entry);
    },
    revoke(evidenceFilename: string) {
      const entry = knownFilename(evidenceFilename);
      const ledger = read();
      if (ledger.blocked) throw unavailable();
      if (ledger.entries.includes(entry)) return;
      if (ledger.entries.length >= MAX_REVOKED_EVIDENCE) {
        write({ ...ledger, blocked: true });
        throw unavailable();
      }
      write({ ...ledger, entries: [...ledger.entries, entry].toSorted() });
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

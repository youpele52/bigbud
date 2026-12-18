import * as FS from "node:fs";
import * as Path from "node:path";

import { writeFileAtomically } from "./cuaDriver.atomicFile";
import { type RuntimePointer, writePointer } from "./cuaDriver.install.pointers";
import { resolveManagedPaths } from "./cuaDriver.paths";
import { readPointerFile } from "./cuaDriver.runtime";

/**
 * Crash-recoverable record of one pointer switch (`install-transaction.json`). It holds only
 * pointers and paths, never captured content. `prepared` is written before any pointer
 * changes; `committed` once `active.json` names the new generation and the switch awaits its
 * hand-off check. The rollback pointer is written first and the active pointer last. The
 * record is removed only when the hand-off is confirmed or the prior pointers are restored.
 */
export interface InstallTransaction {
  readonly schemaVersion: "1";
  readonly phase: "prepared" | "committed";
  readonly stagedPath: string;
  readonly priorActive: RuntimePointer | null;
  readonly priorPrevious: RuntimePointer | null;
  readonly nextActive: RuntimePointer;
  readonly nextPrevious: RuntimePointer | null;
}

export type InstallTransactionStep =
  | "after-prepared-record"
  | "after-previous-pointer"
  | "after-active-pointer"
  | "after-committed-record";

export type InstallTransactionRecovery = "none" | "rolled-back" | "discarded";

function isPointerOrNull(value: unknown): value is RuntimePointer | null {
  return value === null || (typeof value === "object" && !Array.isArray(value));
}

export function readInstallTransaction(baseDir: string): InstallTransaction | null | "corrupt" {
  const { transactionPath } = resolveManagedPaths(baseDir);
  if (!FS.existsSync(transactionPath)) return null;
  const value = readPointerFile(transactionPath);
  if (
    value?.schemaVersion !== "1" ||
    (value.phase !== "prepared" && value.phase !== "committed") ||
    typeof value.stagedPath !== "string" ||
    !isPointerOrNull(value.priorActive) ||
    !isPointerOrNull(value.priorPrevious) ||
    !isPointerOrNull(value.nextPrevious) ||
    value.nextActive === null ||
    !isPointerOrNull(value.nextActive)
  ) {
    return "corrupt";
  }
  return value as unknown as InstallTransaction;
}

function writeTransaction(baseDir: string, transaction: InstallTransaction): void {
  writeFileAtomically(
    resolveManagedPaths(baseDir).transactionPath,
    JSON.stringify(transaction),
    0o600,
  );
}

function removeTransaction(baseDir: string): void {
  FS.rmSync(resolveManagedPaths(baseDir).transactionPath, { force: true });
}

/** Version paths a pending transaction refers to; cleanup must keep all of them. */
export function installTransactionPaths(baseDir: string): string[] {
  const transaction = readInstallTransaction(baseDir);
  if (transaction === null || transaction === "corrupt") return [];
  return [
    transaction.stagedPath,
    ...[
      transaction.priorActive,
      transaction.priorPrevious,
      transaction.nextActive,
      transaction.nextPrevious,
    ].flatMap((pointer) => (typeof pointer?.versionPath === "string" ? [pointer.versionPath] : [])),
  ];
}

/**
 * Switch pointers to a validated staged generation: record, rollback pointer, active pointer,
 * `committed` record. `fault` lets tests stop at every step to model a crash.
 */
export function commitInstallTransaction(input: {
  readonly baseDir: string;
  readonly stagedPath: string;
  readonly nextActive: RuntimePointer;
  readonly nextPrevious: RuntimePointer | null;
  readonly fault?: (step: InstallTransactionStep) => void;
}): InstallTransaction {
  const managed = resolveManagedPaths(input.baseDir);
  const prepared: InstallTransaction = {
    schemaVersion: "1",
    phase: "prepared",
    stagedPath: input.stagedPath,
    priorActive: readPointerFile(managed.activePath),
    priorPrevious: readPointerFile(managed.previousPath),
    nextActive: input.nextActive,
    nextPrevious: input.nextPrevious,
  };
  writeTransaction(input.baseDir, prepared);
  input.fault?.("after-prepared-record");
  if (input.nextPrevious) writePointer(managed.previousPath, input.nextPrevious);
  input.fault?.("after-previous-pointer");
  writePointer(managed.activePath, input.nextActive);
  input.fault?.("after-active-pointer");
  const committed: InstallTransaction = { ...prepared, phase: "committed" };
  writeTransaction(input.baseDir, committed);
  input.fault?.("after-committed-record");
  return committed;
}

/**
 * Restore the pointers a transaction replaced: active first (so the working generation is
 * selected again), then previous. Both referenced directories still exist because cleanup
 * protects every transaction path until the record is removed.
 */
export function rollbackInstallTransaction(baseDir: string): boolean {
  const transaction = readInstallTransaction(baseDir);
  if (transaction === null || transaction === "corrupt") return false;
  const managed = resolveManagedPaths(baseDir);
  writePointer(managed.activePath, transaction.priorActive);
  writePointer(managed.previousPath, transaction.priorPrevious);
  removeTransaction(baseDir);
  return true;
}

/** Accept a committed switch whose hand-off succeeded, then remove what nothing references. */
export function confirmInstallTransaction(
  baseDir: string,
  protectedPaths: Iterable<string> = [],
): void {
  removeTransaction(baseDir);
  cleanupUnreferencedVersions(baseDir, protectedPaths);
}

/**
 * Resolve a transaction an earlier process left behind; run under the install lock before any
 * cleanup. A record still present means the switch was never confirmed by a successful
 * hand-off (the process stopped while switching, refreshing or rolling back), so the prior
 * pointers are restored: only a hand-off check promotes a generation. Restoring is
 * idempotent, so a crash during an earlier rollback is completed too. A corrupt record is
 * discarded: pointers are only ever written atomically, so each file on disk is a complete
 * prior or next value that runtime selection validates anyway.
 */
export function recoverInstallTransaction(baseDir: string): InstallTransactionRecovery {
  const transaction = readInstallTransaction(baseDir);
  if (transaction === null) return "none";
  if (transaction === "corrupt") {
    removeTransaction(baseDir);
    return "discarded";
  }
  rollbackInstallTransaction(baseDir);
  return "rolled-back";
}

function pointerVersionPath(pointer: RuntimePointer | null): string | null {
  return typeof pointer?.versionPath === "string" ? pointer.versionPath : null;
}

/** Generation directories `paths` (pointers, staged dirs, in-use binaries) refer to. */
function generationsReferencedBy(versionsDir: string, paths: Iterable<string>): Set<string> {
  const referenced = new Set<string>();
  for (const path of paths) {
    const relative = Path.relative(versionsDir, path);
    const [entry] = relative.split(Path.sep);
    if (!entry || entry === ".." || Path.isAbsolute(relative)) continue;
    referenced.add(Path.join(versionsDir, entry));
  }
  return referenced;
}

/**
 * Remove generation directories nothing refers to. `active.json`, `previous.json`, every
 * pointer a pending install transaction records, and `protectedPaths` (in-use binaries) are
 * always kept. A failure to remove one directory never stops the others or the caller:
 * cleanup runs after the active pointer is committed and must not undo that commit.
 */
export function cleanupUnreferencedVersions(
  baseDir: string,
  protectedPaths: Iterable<string> = [],
): void {
  const managed = resolveManagedPaths(baseDir);
  if (!FS.existsSync(managed.versionsDir)) return;
  const referenced = generationsReferencedBy(managed.versionsDir, [
    ...[readPointerFile(managed.activePath), readPointerFile(managed.previousPath)]
      .map(pointerVersionPath)
      .filter((value): value is string => value !== null),
    ...protectedPaths,
    ...installTransactionPaths(baseDir),
  ]);
  for (const entry of FS.readdirSync(managed.versionsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const candidate = Path.join(managed.versionsDir, entry.name);
    if (referenced.has(candidate)) continue;
    try {
      FS.rmSync(candidate, { recursive: true, force: true });
    } catch {
      // Retried by the next install or confirmed hand-off.
    }
  }
}

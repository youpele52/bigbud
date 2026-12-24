import * as Crypto from "node:crypto";
import * as FS from "node:fs";
import * as Path from "node:path";

/** An ownerless lock (only possible through outside interference) is broken after this. */
export const INSTALL_LOCK_STALE_MS = 30 * 60_000;

interface LockOwner {
  readonly pid: number;
  readonly token: string;
  readonly acquiredAt: number;
}

export class InstallLockBusyError extends Error {
  constructor() {
    super("Another Computer Use runtime install or repair is in progress.");
  }
}

function readOwner(lockPath: string): LockOwner | null {
  try {
    const value = JSON.parse(FS.readFileSync(Path.join(lockPath, "owner.json"), "utf8")) as Record<
      string,
      unknown
    >;
    return typeof value.pid === "number" &&
      typeof value.token === "string" &&
      typeof value.acquiredAt === "number"
      ? { pid: value.pid, token: value.token, acquiredAt: value.acquiredAt }
      : null;
  } catch {
    return null;
  }
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function isStale(owner: LockOwner | null, lockPath: string, now: number): boolean {
  // A live owner is never displaced, however long it runs; quitting it frees the lock.
  if (owner) return !processIsAlive(owner.pid);
  try {
    // A lock without a readable owner is only possible from outside interference.
    return now - FS.statSync(lockPath).mtimeMs > INSTALL_LOCK_STALE_MS;
  } catch {
    return true;
  }
}

/**
 * Publish a fully written lock directory with one rename: the lock never exists without its
 * owner record, and the rename fails while another non-empty lock directory is present.
 */
function publishLock(lockPath: string, owner: LockOwner): boolean {
  const staging = `${lockPath}.${owner.token}.tmp`;
  FS.mkdirSync(staging, { recursive: true, mode: 0o700 });
  FS.writeFileSync(Path.join(staging, "owner.json"), JSON.stringify(owner), { mode: 0o600 });
  try {
    FS.renameSync(staging, lockPath);
    return true;
  } catch (error) {
    FS.rmSync(staging, { recursive: true, force: true });
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOTEMPTY" || code === "EEXIST" || code === "EPERM") return false;
    throw error;
  }
}

/**
 * Move a stale lock aside and delete it, unless another process replaced it meanwhile: that
 * lock is given back, or left aside (never deleted) when the give-back loses a race.
 */
function breakStaleLock(lockPath: string, observed: LockOwner | null): void {
  const aside = `${lockPath}.${Crypto.randomUUID()}.stale`;
  try {
    FS.renameSync(lockPath, aside);
  } catch {
    return;
  }
  if (readOwner(aside)?.token === observed?.token) {
    FS.rmSync(aside, { recursive: true, force: true });
    return;
  }
  try {
    FS.renameSync(aside, lockPath);
  } catch {
    // Left aside for inspection; its owner's release finds no lock and removes nothing.
  }
}

/**
 * Cross-process install/repair lock for one base directory. Throws `InstallLockBusyError`
 * while a live owner holds it; a lock whose owner exited is broken. Release removes the lock only if this owner still holds it.
 */
export function acquireInstallLock(lockPath: string, now = Date.now()): () => void {
  FS.mkdirSync(Path.dirname(lockPath), { recursive: true });
  const owner: LockOwner = { pid: process.pid, token: Crypto.randomUUID(), acquiredAt: now };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (publishLock(lockPath, owner)) {
      return () => {
        if (readOwner(lockPath)?.token === owner.token) {
          FS.rmSync(lockPath, { recursive: true, force: true });
        }
      };
    }
    const current = readOwner(lockPath);
    if (!isStale(current, lockPath, now)) break;
    breakStaleLock(lockPath, current);
  }
  throw new InstallLockBusyError();
}

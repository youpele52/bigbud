import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { chmodSync, closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import type { MaintenanceObservation } from "@bigbud/contracts/server/maintenance.transport.ts";
import type { DesktopUpdateState } from "@bigbud/contracts/server/ipc.desktop.ts";

// The desktop process can outlive its backend. Journal only small, typed facts,
// never raw exceptions, launch credentials, URLs or package-manager output.
export function updateOutbox(
  root: string,
  deliver: (entry: MaintenanceObservation) => Promise<boolean>,
) {
  let draining = false;
  const directory = join(root, "maintenance");
  const filename = join(directory, "pending.sqlite");
  const database = () => {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const directoryStat = lstatSync(directory);
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink())
      throw new Error("Invalid update outbox");
    if (process.platform !== "win32") chmodSync(directory, 0o700);
    let file = lstatSync(filename, { throwIfNoEntry: false });
    if (file && (!file.isFile() || file.isSymbolicLink())) throw new Error("Invalid update spool");
    if (process.platform !== "win32") {
      if (!file) {
        try {
          closeSync(openSync(filename, "wx", 0o600));
        } catch (error) {
          file = lstatSync(filename, { throwIfNoEntry: false });
          if (!file) throw error;
        }
      }
      file = lstatSync(filename);
      if (!file.isFile() || file.isSymbolicLink()) throw new Error("Invalid update spool");
      chmodSync(filename, 0o600);
    }
    const db = new DatabaseSync(filename);
    db.exec("CREATE TABLE IF NOT EXISTS pending(id TEXT PRIMARY KEY, message TEXT NOT NULL)");
    return db;
  };
  function capture(item: MaintenanceObservation) {
    const db = database();
    try {
      const accepted = db
        .prepare(
          `INSERT OR IGNORE INTO pending(id,message) SELECT ?,? WHERE (SELECT COUNT(*) FROM pending)<512`,
        )
        .run(item.id, JSON.stringify(item));
      if (!accepted.changes && !db.prepare("SELECT id FROM pending WHERE id=?").get(item.id))
        throw new Error("Desktop notification storage is full");
    } finally {
      db.close();
    }
  }
  async function flush() {
    if (draining || !lstatSync(filename, { throwIfNoEntry: false })) return;
    draining = true;
    try {
      for (let i = 0; i < 32; i++) {
        const db = database();
        let row;
        try {
          row = db.prepare("SELECT id,message FROM pending ORDER BY rowid LIMIT 1").get();
        } finally {
          db.close();
        }
        if (!row || typeof row.message !== "string" || typeof row.id !== "string") break;
        const item = JSON.parse(row.message) as MaintenanceObservation;
        if (item.id !== row.id || !(await deliver(item))) break;
        const ack = database();
        try {
          ack.prepare("DELETE FROM pending WHERE id=?").run(row.id);
        } finally {
          ack.close();
        }
      }
    } finally {
      draining = false;
    }
  }
  return { capture, flush };
}

export function downloadObserver(outbox: ReturnType<typeof updateOutbox>, online: () => boolean) {
  let id: string | null = null;
  return (state: DesktopUpdateState, jobId?: string) => {
    const starting = state.status === "downloading" && !id;
    if (starting) id = jobId ?? randomUUID();
    if (!id) return;
    const phase =
      state.status === "downloaded"
        ? "staged"
        : state.errorContext === "download"
          ? online()
            ? "failed"
            : "offline"
          : starting
            ? "start"
            : null;
    if (!phase) return;
    const version = state.downloadedVersion ?? state.availableVersion;
    if (!version) return;
    const code =
      state.message?.match(
        /\b(ENOSPC|EACCES|EPERM|ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|ERR_[A-Z_]{1,60})\b/,
      )?.[1] ?? null;
    const transient =
      code !== null &&
      [
        "ETIMEDOUT",
        "ECONNRESET",
        "ENOTFOUND",
        "EAI_AGAIN",
        "ERR_INTERNET_DISCONNECTED",
        "ERR_NETWORK_CHANGED",
      ].includes(code);
    const effective = phase === "failed" && transient ? "offline" : phase;
    const item: MaintenanceObservation = {
      id: effective === "start" ? `${id}:start` : effective === "offline" ? `${id}:offline` : id,
      phase: effective,
      version,
      code,
      timestamp: Date.now(),
    };
    if (phase !== "start") id = null;
    outbox.capture(item);
    void outbox.flush().catch(() => console.warn("Desktop update notice delivery deferred."));
    return item;
  };
}

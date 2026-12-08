import { DatabaseSync } from "node:sqlite";
import * as FS from "node:fs/promises";
import { isMainThread, parentPort, workerData } from "node:worker_threads";
import { parseOpenCodeUsageRecord, type ExternalUsageRecord } from "./externalUsage.parse.ts";
import { serveOpenCodeBatches } from "./externalUsage.opencode.worker.batch.ts";

interface OpenCodeWorkerInput {
  readonly files: ReadonlyArray<string>;
}

const MAX_ROWS = 50_000;
const PAGE_SIZE = 500;
function record(value: unknown): value is OpenCodeWorkerInput {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as OpenCodeWorkerInput).files)
  );
}

function yieldToCancelMessage() {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

async function readTable(
  db: DatabaseSync,
  table: "message" | "session_message",
  records: Map<string, ExternalUsageRecord>,
  rowLimit: number,
  ambiguous: Set<string>,
) {
  let partial = false;
  const columns = new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as { name?: unknown }[])
      .map((row) => row.name)
      .filter((name): name is string => typeof name === "string"),
  );
  if (
    !columns.has("data") ||
    !columns.has("id") ||
    (table === "session_message" && !columns.has("type"))
  )
    return { partial: true, rowCount: 0 };
  if (rowLimit === 0) return { partial: true, rowCount: 0 };
  const created = columns.has("time_created") ? "time_created" : "NULL";
  const typeFilter = table === "session_message" ? "AND type IN ('assistant', 'compaction')" : "";
  const roleFilter =
    table === "message"
      ? "AND (json_type(data, '$.role') IS NULL OR data ->> '$.role' = 'assistant')"
      : "";
  const statement = db.prepare(`SELECT rowid AS candidateRowid, id, ${created} AS created,
    json_object('role', data -> '$.role', 'tokens', json(data -> '$.tokens'),
      'model', json(data -> '$.model'), 'modelID', data -> '$.modelID',
      'time', json(data -> '$.time'), 'id', data -> '$.id') AS metadata
    FROM ${table} WHERE typeof(data) IN ('text', 'blob') AND json_valid(data, 9) ${typeFilter} ${roleFilter}
    ${created === "NULL" ? "" : `AND ${created} IS NOT NULL`}
    AND rowid < ? ORDER BY rowid DESC LIMIT ${PAGE_SIZE}`);
  let rowCount = 0;
  let cursor = Number.POSITIVE_INFINITY;
  while (rowCount < rowLimit) {
    const rows = statement.all(cursor) as {
      candidateRowid: unknown;
      id: unknown;
      created: unknown;
      metadata: unknown;
    }[];
    if (rows.length === 0) break;
    for (const row of rows) {
      if (rowCount >= rowLimit) break;
      rowCount += 1;
      if (typeof row.candidateRowid === "number") cursor = row.candidateRowid;
      if (typeof row.id !== "string") continue;
      const metadata = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata;
      const usage = parseOpenCodeUsageRecord(metadata, {
        id: row.id,
        ...(typeof row.created === "number" ? { created: row.created } : {}),
      });
      if (!usage) {
        partial = true;
        continue;
      }
      const key = `${usage.provider}:${usage.id}`;
      if (ambiguous.has(key)) continue;
      const existing = records.get(key);
      if (!existing) records.set(key, usage);
      else if (JSON.stringify(existing) !== JSON.stringify(usage)) {
        records.delete(key);
        ambiguous.add(key);
        partial = true;
      }
    }
    if (rows.length < PAGE_SIZE) break;
    await yieldToCancelMessage();
  }
  if (rowCount >= rowLimit) partial = true;
  return { partial, rowCount };
}

export async function readOpenCodeDatabase(
  file: string,
  records: Map<string, ExternalUsageRecord>,
  ambiguous = new Set<string>(),
) {
  let stat;
  try {
    stat = await FS.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) return true;
    if ((await FS.realpath(file)) !== file) return true;
  } catch {
    return true;
  }
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(file, { readOnly: true });
  } catch {
    return true;
  }
  let partial = false;
  try {
    db.exec("PRAGMA query_only = ON");
    const tables = new Set(
      (
        db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as {
          name?: unknown;
        }[]
      )
        .map((row) => row.name)
        .filter((name): name is string => typeof name === "string"),
    );
    const messageTables = (["message", "session_message"] as const).filter((table) =>
      tables.has(table),
    );
    if (messageTables.length === 0) return true;
    let rowCount = 0;
    for (const table of messageTables) {
      try {
        const result = await readTable(db, table, records, MAX_ROWS - rowCount, ambiguous);
        partial ||= result.partial;
        rowCount += result.rowCount;
      } catch {
        partial = true;
      }
    }
  } catch {
    partial = true;
  } finally {
    db.close();
  }
  return partial;
}

async function run(port: NonNullable<typeof parentPort>, input: OpenCodeWorkerInput) {
  const records = new Map<string, ExternalUsageRecord>();
  let detected = false;
  let partial = false;
  const ambiguous = new Set<string>();
  for (const file of input.files) {
    detected = true;
    try {
      if (await readOpenCodeDatabase(file, records, ambiguous)) partial = true;
    } catch {
      partial = true;
    }
  }
  // oxlint-disable-next-line require-post-message-target-origin -- Node worker MessagePort is not a browser Window.
  port.postMessage({ records: [...records.values()], detected, partial });
  port.close();
}

if (
  !isMainThread &&
  parentPort &&
  workerData?.kind === "local-history-opencode" &&
  record(workerData)
) {
  const port = parentPort;
  void run(port, workerData).catch(() => {
    // oxlint-disable-next-line require-post-message-target-origin -- Node worker MessagePort is not a browser Window.
    port.postMessage({ records: [], detected: true, partial: true });
    port.close();
  });
}

if (!isMainThread && parentPort && workerData?.kind === "local-history-opencode-session")
  serveOpenCodeBatches(parentPort);

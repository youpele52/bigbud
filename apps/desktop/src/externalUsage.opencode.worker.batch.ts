import { uncombinedCountersFromUsage } from "./externalUsage.counters.ts";
import { DatabaseSync } from "node:sqlite";
import { parentPort } from "node:worker_threads";
import { parseOpenCodeUsageRecord, type ExternalUsageRecord } from "./externalUsage.parse.ts";

type OpenCodeBatchRange = "24h" | "7d" | "30d" | "all";
export interface OpenCodeBatchInput {
  readonly file: string;
  readonly range: OpenCodeBatchRange;
  readonly generatedAtMs: number;
  readonly tableIndex: number;
  readonly cursorRowid: number | null;
  readonly cursorCreated: number | null;
}
export interface OpenCodeBatchOutput {
  readonly records: ReadonlyArray<ExternalUsageRecord>;
  readonly uncombinedCounters?: NonNullable<ExternalUsageRecord["uncombinedCounters"]>;
  readonly nextTableIndex: number;
  readonly cursorRowid: number | null;
  readonly cursorCreated: number | null;
  readonly tableDone: boolean;
  readonly done: boolean;
  readonly detected: boolean;
  readonly partial: boolean;
}

export function isOpenCodeBatchInput(value: unknown): value is OpenCodeBatchInput {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Partial<OpenCodeBatchInput>;
  return (
    typeof row.file === "string" &&
    (row.range === "24h" || row.range === "7d" || row.range === "30d" || row.range === "all") &&
    typeof row.generatedAtMs === "number" &&
    Number.isFinite(row.generatedAtMs) &&
    typeof row.tableIndex === "number" &&
    Number.isInteger(row.tableIndex) &&
    (row.cursorRowid === null || typeof row.cursorRowid === "number") &&
    (row.cursorCreated === null || typeof row.cursorCreated === "number")
  );
}

function batchRangeStart(range: OpenCodeBatchRange, generatedAtMs: number) {
  const duration =
    range === "24h"
      ? 86_400_000
      : range === "7d"
        ? 604_800_000
        : range === "30d"
          ? 2_592_000_000
          : null;
  return duration === null ? null : generatedAtMs - duration;
}

function openCodeTables(db: DatabaseSync) {
  const names = new Set(
    (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('message', 'session_message')",
        )
        .all() as { name?: unknown }[]
    )
      .map((row) => row.name)
      .filter((name): name is string => typeof name === "string"),
  );
  return (["message", "session_message"] as const).filter((name) => names.has(name));
}

function indexedByCreated(db: DatabaseSync, table: "message" | "session_message") {
  const indexes = db.prepare(`PRAGMA index_list(${table})`).all() as {
    name?: unknown;
    partial?: unknown;
  }[];
  for (const index of indexes) {
    if (typeof index.name !== "string" || index.partial === 1) continue;
    const escaped = index.name.replaceAll('"', '""');
    const columns = db.prepare(`PRAGMA index_info("${escaped}")`).all() as {
      seqno?: unknown;
      name?: unknown;
    }[];
    // Only this shape also orders ties by rowid, avoiding an unbounded sort.
    if (columns.length === 1 && columns[0]?.name === "time_created") return `"${escaped}"`;
  }
  return false;
}

export function readOpenCodeUsageDatabaseBatch(
  input: OpenCodeBatchInput,
  connection?: DatabaseSync,
): OpenCodeBatchOutput {
  let db: DatabaseSync;
  try {
    db = connection ?? new DatabaseSync(input.file, { readOnly: true });
  } catch {
    return {
      records: [],
      nextTableIndex: input.tableIndex,
      cursorRowid: input.cursorRowid,
      cursorCreated: input.cursorCreated,
      tableDone: true,
      done: true,
      detected: true,
      partial: true,
    };
  }
  try {
    db.exec(
      "PRAGMA query_only = ON; PRAGMA trusted_schema = OFF; PRAGMA cache_size = -2048; BEGIN DEFERRED",
    );
    const tables = openCodeTables(db);
    if (input.tableIndex >= tables.length) {
      db.exec("COMMIT");
      return {
        records: [],
        nextTableIndex: tables.length,
        cursorRowid: null,
        cursorCreated: null,
        tableDone: true,
        done: true,
        detected: true,
        partial: tables.length === 0,
      };
    }
    const table = tables[input.tableIndex]!;
    const columns = new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as { name?: unknown }[])
        .map((row) => row.name)
        .filter((name): name is string => typeof name === "string"),
    );
    if (
      !columns.has("data") ||
      !columns.has("id") ||
      (table === "session_message" && !columns.has("type"))
    ) {
      db.exec("COMMIT");
      return {
        records: [],
        nextTableIndex: input.tableIndex + 1,
        cursorRowid: null,
        cursorCreated: null,
        tableDone: true,
        done: input.tableIndex + 1 >= tables.length,
        detected: true,
        partial: true,
      };
    }
    const batchSize = 500;
    const timestampIndex =
      input.range !== "all" && columns.has("time_created") && indexedByCreated(db, table);
    const start = batchRangeStart(input.range, input.generatedAtMs);
    const tableType = table === "session_message" ? "type" : "'assistant'";
    const metadata = `CASE WHEN ${tableType} NOT IN ('assistant','compaction') THEN NULL
      WHEN octet_length(data) <= 2097152 AND json_valid(data, 9) THEN json_object(
        'role',coalesce(data ->> '$.role','assistant'), 'tokens',json(data -> '$.tokens'),
        'model',json(data -> '$.model'), 'modelID',data ->> '$.modelID',
        'time',json_object('created',data ->> '$.time.created')) ELSE NULL END`;
    const values: number[] = [];
    const where: string[] = [];
    if (timestampIndex && start !== null) {
      where.push("time_created BETWEEN ? AND ?");
      values.push(start, input.generatedAtMs);
      if (input.cursorCreated !== null && input.cursorRowid !== null) {
        where.push("(time_created,rowid) < (?,?)");
        values.push(input.cursorCreated, input.cursorRowid);
      }
    } else if (input.cursorRowid !== null) {
      where.push("rowid < ?");
      values.push(input.cursorRowid);
    }
    // All WHERE predicates are key ranges. LIMIT therefore bounds physical candidates,
    // even if none contain counters. The iterator never materializes a page of JSON payloads.
    const rows = db
      .prepare(`SELECT rowid, id, ${columns.has("time_created") ? "time_created" : "NULL"} AS created,
        ${tableType} AS kind, ${metadata} AS metadata FROM ${table} ${timestampIndex ? `INDEXED BY ${timestampIndex}` : ""}
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY ${timestampIndex ? "time_created DESC, " : ""}rowid DESC LIMIT ${batchSize}`)
      .iterate(...values);
    const records: ExternalUsageRecord[] = [];
    let uncombinedCounters: ExternalUsageRecord["uncombinedCounters"];
    let partial = false;
    let cursorRowid = input.cursorRowid;
    let cursorCreated = input.cursorCreated;
    let count = 0;
    for (const row of rows) {
      count++;
      if (typeof row.rowid !== "number" || !Number.isSafeInteger(row.rowid))
        throw new Error("Unsupported row identifier");
      cursorRowid = row.rowid;
      cursorCreated = timestampIndex && typeof row.created === "number" ? row.created : null;
      if (row.kind !== "assistant" && row.kind !== "compaction") continue;
      if (typeof row.id !== "string" || typeof row.metadata !== "string") {
        partial = true;
        continue;
      }
      let value: unknown;
      try {
        value = JSON.parse(row.metadata);
      } catch {
        partial = true;
        continue;
      }
      const record = parseOpenCodeUsageRecord(value, {
        id: row.id,
        ...(typeof row.created === "number" ? { created: row.created } : {}),
      });
      if (!record) {
        const parsed = value as {
          role?: unknown;
          tokens?: Record<string, unknown>;
          time?: { created?: unknown };
        } | null;
        if (parsed?.role !== "assistant") continue;
        const created = parsed.time?.created ?? row.created;
        if (
          parsed.tokens &&
          typeof parsed.tokens === "object" &&
          (start === null ||
            (typeof created === "number" && created >= start && created <= input.generatedAtMs))
        ) {
          const counters = uncombinedCountersFromUsage(parsed.tokens);
          if (counters.length) uncombinedCounters = counters;
        }
        partial = true;
        continue;
      }
      const timestamp = record.timestamp === null ? Number.NaN : Date.parse(record.timestamp);
      if (
        !Number.isFinite(timestamp) ||
        timestamp > input.generatedAtMs ||
        (start !== null && timestamp < start)
      )
        continue;
      if (record.uncombinedCounters?.length) uncombinedCounters = record.uncombinedCounters;
      records.push(record);
    }
    db.exec("COMMIT");
    const tableDone = count < batchSize;
    const nextTableIndex = tableDone ? input.tableIndex + 1 : input.tableIndex;
    return {
      records,
      ...(uncombinedCounters ? { uncombinedCounters } : {}),
      nextTableIndex,
      cursorRowid: tableDone ? null : cursorRowid,
      cursorCreated: tableDone ? null : cursorCreated,
      tableDone,
      done: tableDone && nextTableIndex >= tables.length,
      detected: true,
      partial,
    };
  } catch {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* SQLite may already have rolled back. */
    }
    return {
      records: [],
      nextTableIndex: input.tableIndex,
      cursorRowid: input.cursorRowid,
      cursorCreated: input.cursorCreated,
      tableDone: true,
      done: true,
      detected: true,
      partial: true,
    };
  } finally {
    if (!connection) db.close();
  }
}

/** Keep at most one read-only handle; readOpenCodeUsageDatabaseBatch ends each transaction before replying. */
export function serveOpenCodeBatches(port: NonNullable<typeof parentPort>) {
  let connection: DatabaseSync | undefined;
  let path: string | undefined;
  let identity: string | undefined;
  port.on("message", (msg: { input?: unknown; signature?: unknown }) => {
    if (!isOpenCodeBatchInput(msg?.input) || typeof msg.signature !== "string")
      throw new Error("Invalid batch request");
    if (!connection || path !== msg.input.file || identity !== msg.signature) {
      connection?.close();
      connection = new DatabaseSync(msg.input.file, { readOnly: true });
      path = msg.input.file;
      identity = msg.signature;
    }
    // oxlint-disable-next-line require-post-message-target-origin -- Local worker port.
    port.postMessage(readOpenCodeUsageDatabaseBatch(msg.input, connection));
  });
  port.once("close", () => connection?.close());
}

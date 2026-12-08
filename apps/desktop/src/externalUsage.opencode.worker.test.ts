import { DatabaseSync } from "node:sqlite";
import * as FS from "node:fs/promises";
import * as OS from "node:os";
import * as Path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readOpenCodeDatabase } from "./externalUsage.opencode.worker.ts";
import { readOpenCodeUsageDatabaseBatch } from "./externalUsage.opencode.worker.batch.ts";
import type { ExternalUsageRecord } from "./externalUsage.parse.ts";

let fixture: string | null = null;

async function makeDatabase() {
  fixture = await FS.realpath(await FS.mkdtemp(Path.join(OS.tmpdir(), "bigbud-opencode-fixture-")));
  const file = Path.join(fixture, "opencode.db");
  return { file, db: new DatabaseSync(file) };
}

afterEach(async () => {
  if (fixture) await FS.rm(fixture, { recursive: true, force: true });
  fixture = null;
});

describe("OpenCode SQLite schemas", () => {
  it("reads JSON text and JSONB assistant rows from both supported tables", async () => {
    const { file, db } = await makeDatabase();
    try {
      db.exec(`
        CREATE TABLE message (id TEXT, data TEXT, time_created INTEGER);
        CREATE TABLE session_message (
          id TEXT, type TEXT, data BLOB, time_created INTEGER
        );
      `);
      const message = JSON.stringify({
        role: "assistant",
        tokens: { input: 10, output: 2, cache: { read: 3, write: 0 } },
        model: { id: "text-model" },
        time: { created: 1_798_500_000_000 },
      });
      db.prepare("INSERT INTO message VALUES (?, ?, ?)").run(
        "text-row",
        message,
        1_798_500_000_000,
      );
      const jsonbMessage = JSON.stringify({
        role: "assistant",
        tokens: { input: 20, output: 4, cache: { read: 5, write: 1 } },
        model: { id: "jsonb-model" },
        time: { created: 1_798_500_000_100 },
      });
      db.prepare("INSERT INTO session_message VALUES (?, 'assistant', jsonb(?), ?)").run(
        "jsonb-row",
        jsonbMessage,
        1_798_500_000_100,
      );
    } finally {
      db.close();
    }

    const records = new Map<string, ExternalUsageRecord>();
    expect(await readOpenCodeDatabase(file, records)).toBe(false);
    expect([...records.values()]).toMatchObject([
      { id: "text-row", model: "text-model", inputTokens: 10, outputTokens: 2 },
      {
        id: "jsonb-row",
        model: "jsonb-model",
        inputTokens: 20,
        outputTokens: 4,
        cacheReadTokens: 5,
      },
    ]);
  });

  it("reads valid records from a sparse database larger than the former whole-file limit", async () => {
    const { file, db } = await makeDatabase();
    try {
      db.exec("CREATE TABLE message (id TEXT, data TEXT, time_created INTEGER)");
      db.prepare("INSERT INTO message VALUES (?, ?, ?)").run(
        "sparse-db-row",
        JSON.stringify({
          role: "assistant",
          tokens: { input: 7, output: 1 },
          modelID: "sparse-model",
          time: { created: 1_798_500_000_000 },
        }),
        1_798_500_000_000,
      );
    } finally {
      db.close();
    }
    await FS.truncate(file, 512_000_001);
    const records = new Map<string, ExternalUsageRecord>();
    expect(await readOpenCodeDatabase(file, records)).toBe(false);
    expect([...records.values()]).toMatchObject([
      { id: "sparse-db-row", model: "sparse-model", inputTokens: 7, outputTokens: 1 },
    ]);
    const batch = readOpenCodeUsageDatabaseBatch({
      file,
      range: "all",
      generatedAtMs: 1_798_500_000_000,
      tableIndex: 0,
      cursorRowid: null,
      cursorCreated: null,
    });
    expect(batch.records).toMatchObject([
      { id: "sparse-db-row", model: "sparse-model", inputTokens: 7, outputTokens: 1 },
    ]);
  });

  it("uses v2 assistant and compaction discriminators when payloads omit role", async () => {
    const { file, db } = await makeDatabase();
    const now = 1_798_500_000_000;
    try {
      db.exec("CREATE TABLE session_message (id TEXT, type TEXT, data BLOB, time_created INTEGER)");
      const add = db.prepare("INSERT INTO session_message VALUES (?, ?, jsonb(?), ?)");
      for (const type of ["user", "assistant", "compaction"]) {
        add.run(type, type, JSON.stringify({ modelID: "m", tokens: { input: 7, output: 2 } }), now);
      }
    } finally {
      db.close();
    }
    const batch = readOpenCodeUsageDatabaseBatch({
      file,
      range: "7d",
      generatedAtMs: now,
      tableIndex: 0,
      cursorCreated: null,
      cursorRowid: null,
    });
    expect(batch.partial).toBe(false);
    expect(batch.records.map((r) => r.id).toSorted()).toEqual(["assistant", "compaction"]);
  });

  it("resumes All-range batches beyond the former 50,000-row cap", async () => {
    const { file, db } = await makeDatabase();
    try {
      db.exec("CREATE TABLE message (id TEXT, data TEXT, time_created INTEGER)");
      const insert = db.prepare("INSERT INTO message VALUES (?, ?, ?)");
      db.exec("BEGIN");
      for (let index = 0; index < 50_001; index += 1) {
        insert.run(
          `row-${index}`,
          JSON.stringify({
            role: "assistant",
            tokens: { input: 1, output: 1 },
            modelID: "bounded-model",
          }),
          1_798_500_000_000,
        );
      }
      db.exec("COMMIT");
    } finally {
      db.close();
    }

    let tableIndex = 0;
    let cursorRowid: number | null = null;
    let cursorCreated: number | null = null;
    let recordCount = 0;
    let foundNewest = false;
    let done = false;
    while (!done) {
      const batch = readOpenCodeUsageDatabaseBatch({
        file,
        range: "all",
        generatedAtMs: 1_798_500_000_000,
        tableIndex,
        cursorRowid,
        cursorCreated,
      });
      recordCount += batch.records.length;
      foundNewest ||= batch.records.some((record) => record.id === "row-50000");
      tableIndex = batch.nextTableIndex;
      cursorRowid = batch.cursorRowid;
      cursorCreated = batch.cursorCreated;
      done = batch.done;
    }
    expect(recordCount).toBe(50_001);
    expect(foundNewest).toBe(true);
  });

  it("reads exact recent-range records through a timestamp index, including old rows inserted last", async () => {
    const { file, db } = await makeDatabase();
    const now = Date.parse("2026-12-08T12:00:00.000Z");
    try {
      db.exec(
        "CREATE TABLE message (id TEXT, data TEXT, time_created INTEGER); CREATE INDEX message_time_created ON message(time_created)",
      );
      const insert = db.prepare("INSERT INTO message VALUES (?, ?, ?)");
      for (let index = 0; index < 620; index += 1) {
        const timestamp = index < 3 ? now - index * 1000 : Date.parse("2020-01-01T00:00:00Z");
        insert.run(
          `range-${index}`,
          JSON.stringify({
            role: "assistant",
            tokens: { input: 1, output: 0 },
            time: { created: timestamp },
          }),
          timestamp,
        );
      }
      // A matching record with a low rowid still belongs in the indexed date window.
      insert.run(
        "range-old-rowid",
        JSON.stringify({
          role: "assistant",
          tokens: { input: 2, output: 0 },
          time: { created: now - 4000 },
        }),
        now - 4000,
      );
    } finally {
      db.close();
    }
    let next: { tableIndex: number; cursorRowid: number | null; cursorCreated: number | null } = {
      tableIndex: 0,
      cursorRowid: null,
      cursorCreated: null,
    };
    const records: ExternalUsageRecord[] = [];
    let done = false;
    while (!done) {
      const batch = readOpenCodeUsageDatabaseBatch({
        file,
        range: "24h",
        generatedAtMs: now,
        ...next,
      });
      records.push(...batch.records);
      next = {
        tableIndex: batch.nextTableIndex,
        cursorRowid: batch.cursorRowid,
        cursorCreated: batch.cursorCreated,
      };
      done = batch.done;
    }
    expect(records).toHaveLength(4);
    expect(records.map((record) => record.id)).toContain("range-old-rowid");
  });

  it("resumes rowid fallback pages without assuming insertion timestamps are monotonic", async () => {
    const { file, db } = await makeDatabase();
    const now = Date.parse("2026-12-08T12:00:00.000Z");
    try {
      db.exec("CREATE TABLE message (id TEXT, data TEXT, time_created INTEGER)");
      const insert = db.prepare("INSERT INTO message VALUES (?, ?, ?)");
      insert.run(
        "fallback-recent",
        JSON.stringify({
          role: "assistant",
          tokens: { input: 9, output: 0 },
          time: { created: now - 1000 },
        }),
        now - 1000,
      );
      for (let index = 0; index < 510; index += 1) {
        const timestamp = Date.parse("2019-01-01T00:00:00Z");
        insert.run(
          `fallback-old-${index}`,
          JSON.stringify({
            role: "assistant",
            tokens: { input: 1, output: 0 },
            time: { created: timestamp },
          }),
          timestamp,
        );
      }
    } finally {
      db.close();
    }
    const first = readOpenCodeUsageDatabaseBatch({
      file,
      range: "24h",
      generatedAtMs: now,
      tableIndex: 0,
      cursorRowid: null,
      cursorCreated: null,
    });
    expect(first.done).toBe(false);
    expect(first.records).toHaveLength(0);
    const second = readOpenCodeUsageDatabaseBatch({
      file,
      range: "24h",
      generatedAtMs: now,
      tableIndex: first.nextTableIndex,
      cursorRowid: first.cursorRowid,
      cursorCreated: first.cursorCreated,
    });
    expect(second.records.map((record) => record.id)).toContain("fallback-recent");
    expect(second.done).toBe(true);
  });

  it("keeps usable sibling tables and existing records when a database cannot be opened", async () => {
    const { file, db } = await makeDatabase();
    try {
      db.exec("CREATE TABLE message (id TEXT, data TEXT, time_created INTEGER)");
      db.prepare("INSERT INTO message VALUES (?, ?, ?)").run(
        "usable-row",
        JSON.stringify({
          role: "assistant",
          tokens: { input: 7, output: 1 },
          modelID: "usable-model",
          time: { created: 1_798_500_000_000 },
        }),
        1_798_500_000_000,
      );
    } finally {
      db.close();
    }
    const records = new Map<string, ExternalUsageRecord>();
    expect(await readOpenCodeDatabase(file, records)).toBe(false);
    expect(await readOpenCodeDatabase(Path.join(fixture!, "missing.db"), records)).toBe(true);
    expect([...records.values()].map(({ id }) => id)).toEqual(["usable-row"]);
  });

  it("marks conflicting duplicate IDs partial and excludes their ambiguous totals", async () => {
    const { file, db } = await makeDatabase();
    try {
      db.exec(`
        CREATE TABLE message (id TEXT, data TEXT, time_created INTEGER);
        CREATE TABLE session_message (id TEXT, type TEXT, data TEXT, time_created INTEGER);
      `);
      const created = 1_798_500_000_000;
      db.prepare("INSERT INTO message VALUES (?, ?, ?)").run(
        "duplicate-row",
        JSON.stringify({ role: "assistant", tokens: { input: 10, output: 2 }, modelID: "model" }),
        created,
      );
      db.prepare("INSERT INTO session_message VALUES (?, 'assistant', ?, ?)").run(
        "duplicate-row",
        JSON.stringify({ role: "assistant", tokens: { input: 100, output: 2 }, modelID: "model" }),
        created,
      );
    } finally {
      db.close();
    }
    const records = new Map<string, ExternalUsageRecord>();
    expect(await readOpenCodeDatabase(file, records)).toBe(true);
    expect(records.size).toBe(0);
  });

  it("falls back to the supported table when another table has an unsupported layout", async () => {
    const { file, db } = await makeDatabase();
    try {
      db.exec(`
        CREATE TABLE session_message (id TEXT, type TEXT, payload TEXT);
        CREATE TABLE message (id TEXT, data TEXT, time_created INTEGER);
      `);
      db.prepare("INSERT INTO message VALUES (?, ?, ?)").run(
        "legacy-row",
        JSON.stringify({
          role: "assistant",
          tokens: { input: 7, output: 1 },
          modelID: "legacy-model",
        }),
        1_798_500_000_000,
      );
    } finally {
      db.close();
    }

    const records = new Map<string, ExternalUsageRecord>();
    expect(await readOpenCodeDatabase(file, records)).toBe(true);
    expect([...records.values()]).toMatchObject([
      { id: "legacy-row", model: "legacy-model", inputTokens: 7, outputTokens: 1 },
    ]);
  });
});

import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import {
  readOpenCodeUsageDatabaseBatch,
  type OpenCodeBatchInput,
} from "./externalUsage.opencode.worker.batch";
import { buildExternalUsageSummary } from "./externalUsage.summary";
import { mergeExternalUsageSummaries } from "./externalUsage.summary.merge";
import type { ServerUsageSummaryResult } from "@bigbud/contracts/server/usage.ts";

it("carries OpenCode's native tokens.total through SQLite pages, splits and the Unsplit token mix", () => {
  const db = new DatabaseSync(":memory:");
  const now = Date.parse("2026-12-01T10:00:00Z");
  try {
    db.exec("CREATE TABLE message (id TEXT PRIMARY KEY, time_created INTEGER, data TEXT)");
    const insert = db.prepare("INSERT INTO message VALUES (?, ?, ?)");
    for (let i = 0; i < 501; i++) {
      const tokens =
        i === 0 ? { input: 4, output: 2, cache: { read: 3, write: 1 } } : { total: 12 };
      insert.run(
        `test-${i}`,
        now - i,
        JSON.stringify({ role: "assistant", modelID: "fixture", tokens }),
      );
    }
    const input: OpenCodeBatchInput = {
      file: ":memory:",
      range: "7d",
      generatedAtMs: now,
      tableIndex: 0,
      cursorCreated: null,
      cursorRowid: null,
    };
    let summary: ServerUsageSummaryResult | undefined;
    for (let page = 0; page < 2; page++) {
      const batch = readOpenCodeUsageDatabaseBatch(input, db);
      expect(batch.records).toHaveLength(page === 0 ? 500 : 1);
      const built = buildExternalUsageSummary({
        records: batch.records,
        providers: [],
        range: "7d",
        generatedAt: new Date(now),
        partial: false,
      });
      summary = summary ? mergeExternalUsageSummaries(summary, built.summary) : built.summary;
      expect(batch.done).toBe(page === 1);
      Object.assign(input, {
        tableIndex: batch.nextTableIndex,
        cursorRowid: batch.cursorRowid,
        cursorCreated: batch.cursorCreated,
      });
    }
    expect(summary?.totals).toMatchObject({
      usedTokens: 6010,
      tokenMix: {
        unclassifiedTokens: 6000,
        inputTokens: 4,
        outputTokens: 2,
        cacheReadTokens: 3,
        cacheWriteTokens: 1,
      },
    });
    expect(summary?.providers).toMatchObject([{ id: "opencode", usedTokens: 6010 }]);
    expect(summary?.models).toMatchObject([{ id: "fixture", usedTokens: 6010 }]);
    expect(summary?.buckets).toMatchObject([{ usedTokens: 6010 }]);
  } finally {
    db.close();
  }
});

it("exposes only numeric usage fields from an unchartable assistant row, not a row with an invented total", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE message (id TEXT PRIMARY KEY, time_created INTEGER, data TEXT)");
    const insert = db.prepare("INSERT INTO message VALUES (?,?,?)");
    insert.run("user", 20, JSON.stringify({ role: "user", tokens: { input: 12345 } }));
    insert.run(
      "assistant",
      20,
      JSON.stringify({
        role: "assistant",
        tokens: {
          input: 120,
          cache: { read: 40 },
          privateText: "must not escape",
          privateNumber: 321,
        },
      }),
    );
    const batch = readOpenCodeUsageDatabaseBatch(
      {
        file: ":memory:",
        range: "7d",
        generatedAtMs: 20,
        tableIndex: 0,
        cursorCreated: null,
        cursorRowid: null,
      },
      db,
    );
    expect(batch.records).toEqual([]);
    expect(batch.uncombinedCounters).toEqual([
      { field: "input", value: 120 },
      { field: "cache.read", value: 40 },
    ]);
    expect(JSON.stringify(batch)).not.toContain("private");
  } finally {
    db.close();
  }
});

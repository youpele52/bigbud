import { EventEmitter } from "node:events";
import { DatabaseSync } from "node:sqlite";
import * as FS from "node:fs/promises";
import * as OS from "node:os";
import * as Path from "node:path";
import type { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import {
  readOpenCodeUsageBatch,
  resolveOpenCodeUsageRoots,
  runOpenCodeReader,
} from "./externalUsage.opencode.ts";
import type {
  OpenCodeBatchInput,
  OpenCodeBatchOutput,
} from "./externalUsage.opencode.worker.batch.ts";
import { readOpenCodeUsageDatabaseBatch } from "./externalUsage.opencode.worker.batch.ts";

describe("OpenCode data directories", () => {
  it("checks the XDG override, CLI default and previous macOS location", () => {
    expect(resolveOpenCodeUsageRoots("/fixture", "darwin", "/fixture/custom")).toEqual([
      "/fixture/custom/opencode",
      "/fixture/.local/share/opencode",
      "/fixture/Library/Application Support/opencode",
    ]);
  });
  it("ignores relative overrides and deduplicates equivalent roots", () => {
    for (const xdg of [undefined, "relative", "/fixture/.local/share/"]) {
      expect(resolveOpenCodeUsageRoots("/fixture", "linux", xdg)).toEqual([
        "/fixture/.local/share/opencode",
      ]);
    }
  });
  it("discovers and reads a managed v2 session_message database under its owned profile", async () => {
    const profile = await FS.realpath(
      await FS.mkdtemp(Path.join(OS.tmpdir(), "bigbud-v2-profile-")),
    );
    batchRoot = profile;
    const root = Path.join(profile, "data", "opencode");
    await FS.mkdir(root, { recursive: true });
    const file = Path.join(root, "opencode.db");
    const generatedAtMs = 1_798_500_000_000;
    const db = new DatabaseSync(file);
    try {
      db.exec("CREATE TABLE session_message (id TEXT, type TEXT, data BLOB, time_created INTEGER)");
      db.prepare("INSERT INTO session_message VALUES (?, 'assistant', jsonb(?), ?)").run(
        "managed-v2-assistant",
        JSON.stringify({
          modelID: "fixture-model",
          tokens: { input: 31, output: 4, reasoning: 2, cache: { read: 8, write: 1 } },
          time: { created: generatedAtMs },
        }),
        generatedAtMs,
      );
    } finally {
      db.close();
    }
    const roots = resolveOpenCodeUsageRoots("/fixture", "darwin", undefined, profile);
    const result = await readOpenCodeUsageBatch(
      roots,
      "30d",
      generatedAtMs,
      null,
      () => true,
      async (input) => readOpenCodeUsageDatabaseBatch(input),
    );
    expect(result).toMatchObject({ detected: true, partial: false, done: true });
    expect(result.records).toMatchObject([
      {
        id: "managed-v2-assistant",
        provider: "opencode",
        model: "fixture-model",
        inputTokens: 31,
        outputTokens: 6,
        cacheReadTokens: 8,
        cacheWriteTokens: 1,
      },
    ]);
  });

  it("includes only the selected isolated profile's managed data directory", () => {
    expect(resolveOpenCodeUsageRoots("/fixture", "darwin", undefined, "/owned/v2-profile")).toEqual(
      [
        "/owned/v2-profile/data/opencode",
        "/fixture/.local/share/opencode",
        "/fixture/Library/Application Support/opencode",
      ],
    );
  });
  it("retains the Windows roaming directory", () => {
    expect(resolveOpenCodeUsageRoots("C:\\fixture", "win32")).toContain(
      "C:\\fixture\\AppData\\Roaming\\opencode",
    );
  });
});

describe("OpenCode worker launcher", () => {
  it("settles partial when a worker exits successfully without sending a result", async () => {
    const worker = new EventEmitter() as Worker;
    worker.terminate = async () => 0;
    const result = runOpenCodeReader(
      ["/synthetic/opencode.db"],
      () => true,
      () => worker,
    );
    setImmediate(() => worker.emit("exit", 0));
    await expect(result).resolves.toEqual({
      records: [],
      detected: true,
      partial: true,
    });
  });

  it("turns worker construction failures into partial coverage", async () => {
    await expect(
      runOpenCodeReader(
        ["/synthetic/opencode.db"],
        () => true,
        () => {
          throw new Error("synthetic worker failure");
        },
      ),
    ).resolves.toEqual({ records: [], detected: true, partial: true });
  });
});

let batchRoot: string | null = null;
afterEach(async () => {
  if (batchRoot) await FS.rm(batchRoot, { recursive: true, force: true });
  batchRoot = null;
});

async function makeBatchRoot() {
  batchRoot = await FS.realpath(
    await FS.mkdtemp(Path.join(OS.tmpdir(), "bigbud-opencode-checkpoint-")),
  );
  await FS.writeFile(Path.join(batchRoot, "opencode.db"), "synthetic database fixture");
  return batchRoot;
}

function mockBatchWorker(result: (input: OpenCodeBatchInput) => OpenCodeBatchOutput) {
  return async (input: OpenCodeBatchInput) => result(input);
}

describe("OpenCode resumable batches", () => {
  it("returns and resumes a serializable cursor one worker batch at a time", async () => {
    const root = await makeBatchRoot();
    const inputs: OpenCodeBatchInput[] = [];
    const first = await readOpenCodeUsageBatch(
      [root],
      "all",
      1_798_500_000_000,
      null,
      () => true,
      mockBatchWorker((input) => {
        inputs.push(input);
        return {
          records: [],
          nextTableIndex: 0,
          cursorRowid: 42,
          cursorCreated: null,
          tableDone: false,
          done: false,
          detected: true,
          partial: false,
        };
      }),
    );
    expect(first.done).toBe(false);
    expect(first.checkpoint).toMatchObject({ fileIndex: 0, tableIndex: 0, cursorRowid: 42 });
    const second = await readOpenCodeUsageBatch(
      [root],
      "all",
      1_798_500_000_000,
      first.checkpoint,
      () => true,
      mockBatchWorker((input) => {
        inputs.push(input);
        return {
          records: [],
          nextTableIndex: 2,
          cursorRowid: null,
          cursorCreated: null,
          tableDone: true,
          done: true,
          detected: true,
          partial: false,
        };
      }),
    );
    expect(inputs.map((input) => input.cursorRowid)).toEqual([null, 42]);
    expect(second.done).toBe(true);
    expect(second.checkpoint).toBeNull();
  });

  it("signals reset and returns no stale batch when a database is replaced", async () => {
    const root = await makeBatchRoot();
    const generatedAtMs = 1_798_500_000_000;
    const first = await readOpenCodeUsageBatch(
      [root],
      "7d",
      generatedAtMs,
      null,
      () => true,
      mockBatchWorker(() => ({
        records: [],
        nextTableIndex: 0,
        cursorRowid: 12,
        cursorCreated: null,
        tableDone: false,
        done: false,
        detected: true,
        partial: false,
      })),
    );
    const db = Path.join(root, "opencode.db");
    const replacement = Path.join(root, "replacement.db");
    await FS.writeFile(replacement, "replacement synthetic db fixture with changed identity");
    await FS.rename(replacement, db);
    const result = await readOpenCodeUsageBatch(
      [root],
      "7d",
      generatedAtMs,
      first.checkpoint,
      () => true,
      mockBatchWorker(() => ({
        records: [],
        nextTableIndex: 0,
        cursorRowid: 12,
        cursorCreated: null,
        tableDone: false,
        done: false,
        detected: true,
        partial: false,
      })),
    );
    expect(result).toMatchObject({ reset: true, checkpoint: null, records: [], partial: true });
    expect(result.done).toBe(false);
  });
});

import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import {
  createTransferJob,
  enqueueTransferCleanup,
  listTransferCleanup,
  listTransferSnapshots,
  updateTransferSnapshot,
} from "./transferJournal.ts";

it.effect("persists transfer job snapshots and cleanup work", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 188 });
    const transferId = "11".repeat(16);
    yield* createTransferJob(sql, {
      transferId,
      direction: "upload",
      kind: "agent",
      sourceTargetId: null,
      sourceRoot: null,
      sourcePaths: ["/tmp/source.txt"],
      destinationTargetId: "target-1",
      destinationRoot: "/workspace",
      destinationRelative: "dest/source.txt",
      placement: "tree",
      createdAt: "2026-11-30T00:00:00.000Z",
      expiresAt: "2026-12-01T00:00:00.000Z",
    });
    const snapshot: TransferSnapshot = {
      transferId,
      state: "running",
      bytesDone: 1024,
      bytesTotal: 2048,
      filesDone: 1,
      filesTotal: 2,
      savedByDelta: 0,
      warnings: [
        { code: "UNSAFE_SYMLINK", entryPath: "docs/link", message: "Unsafe link omitted." },
      ],
      published: [
        {
          sourcePath: "source.txt",
          destinationPath: "source (2).txt",
          renamed: true,
          sizeBytes: 1024,
        },
      ],
    };
    yield* updateTransferSnapshot(sql, snapshot, "2026-11-30T00:00:01.000Z");
    assert.deepEqual(yield* listTransferSnapshots(sql), [{ ...snapshot, activeFiles: [] }]);
    yield* enqueueTransferCleanup(sql, "target-1", transferId, "2026-11-30T00:00:02.000Z");
    assert.deepEqual(yield* listTransferCleanup(sql, "target-1"), [transferId]);
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);

import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { runMigrations } from "../persistence/Migrations.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import {
  createTransferJob,
  listTransferSnapshots,
  updateTransferSnapshot,
} from "./transferJournal.ts";
import { hideCompletedTransferHistory } from "./transferJournal.history.ts";

it.effect("hides only completed history persistently without deleting journal snapshots", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 193 });
    for (const [transferId, state] of [
      ["a1".repeat(16), "done"],
      ["b2".repeat(16), "running"],
    ] as const) {
      yield* createTransferJob(sql, {
        transferId,
        direction: "upload",
        kind: "agent",
        sourceTargetId: null,
        sourceRoot: null,
        sourcePaths: ["/source"],
        destinationTargetId: "target",
        destinationRoot: "/workspace",
        destinationRelative: "file",
        placement: "tree",
        createdAt: "2026-12-07T00:00:00.000Z",
        expiresAt: "2026-12-08T00:00:00.000Z",
      });
      yield* updateTransferSnapshot(
        sql,
        {
          transferId,
          state,
          bytesDone: 1,
          bytesTotal: 1,
          filesDone: 1,
          filesTotal: 1,
          savedByDelta: 0,
          warnings: [],
          published: [
            { sourcePath: "/source", destinationPath: "/workspace/file", renamed: false },
          ],
        },
        "2026-12-07T00:01:00.000Z",
      );
    }

    assert.deepEqual(yield* hideCompletedTransferHistory(sql, "2026-12-07T00:02:00.000Z"), [
      "a1".repeat(16),
    ]);
    assert.deepEqual(yield* hideCompletedTransferHistory(sql, "2026-12-07T00:03:00.000Z"), []);
    assert.deepEqual(
      (yield* listTransferSnapshots(sql, false)).map(({ transferId }) => transferId),
      ["b2".repeat(16)],
    );
    assert.strictEqual((yield* listTransferSnapshots(sql)).length, 2);
    assert.deepEqual(
      yield* sql<{
        transferId: string;
      }>`SELECT transfer_id AS transferId FROM transfer_history_hidden`,
      [{ transferId: "a1".repeat(16) }],
    );
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);

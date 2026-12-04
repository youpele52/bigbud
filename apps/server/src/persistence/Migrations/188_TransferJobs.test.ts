import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { latestMigrationId, runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";

const columns = (sql: SqlClient.SqlClient, table: string) =>
  sql<{ name: string }>`SELECT name FROM pragma_table_info(${table}) ORDER BY cid`;

it.effect("adds transfer job persistence and cleanup queue on a fresh database", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 188 });
    assert.isAtLeast(latestMigrationId, 188);
    assert.deepEqual(
      (yield* columns(sql, "transfer_jobs")).map((row) => row.name),
      [
        "transfer_id",
        "direction",
        "kind",
        "source_target_id",
        "source_root",
        "source_paths_json",
        "destination_target_id",
        "destination_root",
        "destination_relative",
        "placement",
        "state",
        "reason",
        "bytes_total",
        "bytes_done",
        "files_total",
        "files_done",
        "saved_by_delta",
        "warnings_json",
        "published_json",
        "active_files_json",
        "created_at",
        "updated_at",
        "expires_at",
      ],
    );
    assert.deepEqual(
      (yield* columns(sql, "transfer_cleanup")).map((row) => row.name),
      ["target_id", "transfer_id", "queued_at"],
    );
    assert.deepEqual(yield* sql`SELECT * FROM transfer_jobs`, []);
    assert.deepEqual(yield* sql`SELECT * FROM transfer_cleanup`, []);
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);

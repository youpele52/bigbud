import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { latestMigrationId } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import Migration0191 from "./191_TransferJobActiveFiles.ts";

it.effect("adds active transfer file state to an existing transfer journal", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      CREATE TABLE transfer_jobs (
        transfer_id TEXT PRIMARY KEY,
        published_json TEXT NOT NULL DEFAULT '[]'
      )
    `;
    yield* sql`INSERT INTO transfer_jobs (transfer_id) VALUES ('legacy-job')`;

    yield* Migration0191;
    yield* Migration0191;

    const columns = yield* sql<{ name: string }>`
      SELECT name FROM pragma_table_info('transfer_jobs') ORDER BY cid
    `;
    assert.include(
      columns.map((column) => column.name),
      "active_files_json",
    );
    assert.deepEqual(
      yield* sql<{ active_files_json: string }>`
        SELECT active_files_json FROM transfer_jobs WHERE transfer_id = 'legacy-job'
      `,
      [{ active_files_json: "[]" }],
    );
    assert.isAtLeast(latestMigrationId, 191);
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);

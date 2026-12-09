import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { latestMigrationId } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import Migration0193 from "./193_TransferHistoryHidden.ts";

it.effect("creates the persisted transfer-history hidden marker table idempotently", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Migration0193;
    yield* Migration0193;
    yield* sql`
      INSERT INTO transfer_history_hidden (transfer_id, hidden_at)
      VALUES ('11', '2026-12-07T00:00:00.000Z')
    `;
    assert.deepEqual(
      yield* sql<{ transfer_id: string }>`SELECT transfer_id FROM transfer_history_hidden`,
      [{ transfer_id: "11" }],
    );
    assert.isAtLeast(latestMigrationId, 193);
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);

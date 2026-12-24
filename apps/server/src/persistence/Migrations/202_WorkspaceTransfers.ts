import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE workspace_transfers (
    transfer_id TEXT PRIMARY KEY NOT NULL,
    task_id TEXT NOT NULL REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
    sequence INTEGER NOT NULL,
    checkpoint TEXT NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
  )`;
  yield* sql`CREATE INDEX workspace_transfers_task ON workspace_transfers(task_id)`;
});

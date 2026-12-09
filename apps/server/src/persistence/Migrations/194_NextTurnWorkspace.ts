import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS last_dispatched_workspaces (
    thread_id TEXT PRIMARY KEY,
    workspace_json TEXT NOT NULL,
    message_id TEXT NOT NULL,
    dispatched_at TEXT NOT NULL
  )`;
});

import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS transfer_history_hidden (
      transfer_id TEXT PRIMARY KEY,
      hidden_at TEXT NOT NULL
    )
  `;
});

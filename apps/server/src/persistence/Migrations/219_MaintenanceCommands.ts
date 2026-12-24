import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Update commands the user typed, for a listed tool or for one they added. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE maintenance_commands (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      command TEXT NOT NULL,
      program TEXT,
      website TEXT,
      created INTEGER NOT NULL,
      updated INTEGER NOT NULL
    )
  `;
});

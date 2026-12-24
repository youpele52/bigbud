import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE projection_threads ADD COLUMN pending_mode_selection_json TEXT`;
  yield* sql`ALTER TABLE provider_session_runtime ADD COLUMN provider_mode_selection_json TEXT`;
});

import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Stores each thread's provider-native mode selection as JSON. NULL means the
 * selection is derived from the legacy runtime/interaction mode columns.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    ALTER TABLE projection_threads
    ADD COLUMN provider_mode_selection_json TEXT
  `;
});

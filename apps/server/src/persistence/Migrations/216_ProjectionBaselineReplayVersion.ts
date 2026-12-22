import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Records the projection rules a baseline was captured under (`PROJECTION_REPLAY_VERSION`).
 * Existing baselines stay NULL: their rules are unknown, so the next baseline starts afresh.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE projection_baselines ADD COLUMN replay_version INTEGER`;
});

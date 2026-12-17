import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS maintenance_source_retries (
 installation TEXT PRIMARY KEY, evidence TEXT NOT NULL, attempt INTEGER NOT NULL CHECK(attempt BETWEEN 1 AND 3), due INTEGER NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS maintenance_copilot_retries (
 job_id TEXT PRIMARY KEY, incident_id TEXT NOT NULL UNIQUE, failed INTEGER NOT NULL DEFAULT 0 CHECK(failed IN (0,1)))`;
});

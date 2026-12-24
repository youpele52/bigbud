import * as SqlClient from "effect/sql/SqlClient";
import * as Effect from "effect/Effect";

// Neither table stores prompts, file contents, keys or provider start intents.
// A ticket correlates a phase, not a credential: every phase requires SSH and
// the same enrolled grant. Never cascade an uncertain claim on grant revocation.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE peer_inspection_enrollments(grant_id TEXT PRIMARY KEY NOT NULL REFERENCES peer_grants(grant_id),project_id TEXT NOT NULL) WITHOUT ROWID`;
  yield* sql`CREATE TABLE peer_scoped_inspections (
    dispatch_id TEXT PRIMARY KEY NOT NULL, grant_id TEXT NOT NULL, digest TEXT NOT NULL,
    ticket TEXT NOT NULL UNIQUE, state TEXT NOT NULL, expires_at INTEGER NOT NULL,
    result_id TEXT, bytes INTEGER CHECK(bytes BETWEEN 0 AND 65536))`;
  yield* sql`CREATE INDEX peer_scoped_expiry ON peer_scoped_inspections(expires_at)`;
  yield* sql`CREATE TABLE peer_inspection_dispatches (
    dispatch_id TEXT PRIMARY KEY NOT NULL, thread_id TEXT NOT NULL, turn_id TEXT NOT NULL,
    pairing_id TEXT NOT NULL, pairing_digest TEXT NOT NULL, binding TEXT NOT NULL, request_json TEXT NOT NULL,
    expires_at INTEGER NOT NULL, ticket TEXT, result_id TEXT, bytes INTEGER CHECK(bytes BETWEEN 0 AND 65536),
    state TEXT NOT NULL CHECK(state IN ('pending','prepared','claimed','result','acknowledged','revoking','cancelled')),
    UNIQUE(thread_id,turn_id))`;
  yield* sql`CREATE INDEX peer_inspection_dispatch_expiry ON peer_inspection_dispatches(expires_at)`;
});

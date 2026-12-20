import * as SqlClient from "effect/sql/SqlClient";
import * as Effect from "effect/Effect";

// A durable hint for a draft/queue, never an operation, user prompt, session
// handle or task grant. A resumed choice must pass fresh authenticated admission.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE workspace_reference_pins(
   id TEXT PRIMARY KEY NOT NULL, backend_id TEXT NOT NULL, thread_id TEXT NOT NULL,
   provider TEXT NOT NULL, snapshot TEXT NOT NULL CHECK(length(snapshot)<=32768),
   created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL) WITHOUT ROWID`;
  yield* sql`CREATE INDEX workspace_pin_owner ON workspace_reference_pins(backend_id,thread_id)`;
  yield* sql`CREATE INDEX workspace_pin_expiry ON workspace_reference_pins(expires_at)`;
  yield* sql`CREATE TRIGGER workspace_pin_deselect AFTER DELETE ON workspace_isolation_fences BEGIN DELETE FROM workspace_reference_pins WHERE thread_id=OLD.thread_id; END`;
  yield* sql`CREATE TRIGGER workspace_pin_delete AFTER DELETE ON projection_threads BEGIN DELETE FROM workspace_reference_pins WHERE thread_id=OLD.thread_id; END`;
  yield* sql`CREATE TRIGGER workspace_pin_retire AFTER UPDATE OF archived_at,deleted_at,deleting_at ON projection_threads WHEN NEW.archived_at IS NOT NULL OR NEW.deleted_at IS NOT NULL OR NEW.deleting_at IS NOT NULL BEGIN DELETE FROM workspace_reference_pins WHERE thread_id=NEW.thread_id; END`;
  yield* sql`CREATE TRIGGER workspace_pin_revoke AFTER UPDATE OF status ON workspace_tasks WHEN NEW.status='revoked' BEGIN DELETE FROM workspace_reference_pins WHERE backend_id=NEW.backend_id AND thread_id=NEW.thread_id; END`;
});

import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// SQLite cannot widen a CHECK in place. Rebuild the fence table with the same
// restrictions plus the private Pi runtime; every existing row is preserved.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DROP TRIGGER IF EXISTS workspace_pin_deselect`;
  yield* sql`DROP TRIGGER IF EXISTS workspace_isolation_fence_purged`;
  yield* sql`DROP TRIGGER IF EXISTS workspace_isolation_fence_capacity`;
  yield* sql`CREATE TABLE workspace_isolation_fences_next (
    thread_id TEXT PRIMARY KEY NOT NULL CHECK(length(thread_id) BETWEEN 1 AND 512 AND thread_id=trim(thread_id)),
    provider TEXT NOT NULL CHECK(provider IN ('codex','claudeAgent','copilot','pi'))
  ) WITHOUT ROWID`;
  yield* sql`INSERT INTO workspace_isolation_fences_next(thread_id,provider)
    SELECT thread_id,provider FROM workspace_isolation_fences`;
  yield* sql`DROP TABLE workspace_isolation_fences`;
  yield* sql`ALTER TABLE workspace_isolation_fences_next RENAME TO workspace_isolation_fences`;
  yield* sql`CREATE TRIGGER workspace_isolation_fence_capacity BEFORE INSERT ON workspace_isolation_fences
    WHEN NOT EXISTS(SELECT 1 FROM workspace_isolation_fences WHERE thread_id=NEW.thread_id)
      AND (SELECT count(*) FROM workspace_isolation_fences)>=256
    BEGIN SELECT RAISE(ABORT,'Workspace isolation selection capacity reached'); END`;
  yield* sql`CREATE TRIGGER workspace_isolation_fence_purged AFTER UPDATE OF status ON purge_jobs
    WHEN NEW.entity_kind='thread' AND NEW.status='completed' AND OLD.status<>'completed'
    BEGIN DELETE FROM workspace_isolation_fences WHERE thread_id=NEW.entity_id; END`;
  yield* sql`CREATE TRIGGER workspace_pin_deselect AFTER DELETE ON workspace_isolation_fences BEGIN DELETE FROM workspace_reference_pins WHERE thread_id=OLD.thread_id; END`;
});

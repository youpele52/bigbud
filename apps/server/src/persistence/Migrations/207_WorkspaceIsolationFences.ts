import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// A desktop draft can precede projection_threads. This is a restriction, not
// permission: no endpoint, credentials, capability, message or grant survives.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE workspace_isolation_fences (
    thread_id TEXT PRIMARY KEY NOT NULL CHECK(length(thread_id) BETWEEN 1 AND 512 AND thread_id=trim(thread_id)),
    provider TEXT NOT NULL CHECK(provider IN ('codex','claudeAgent','copilot'))
  ) WITHOUT ROWID`;
  // Refuse new choices at capacity. Age, projection rebuilds, interruption and
  // provider rollback must never silently turn an opted-in thread into a native one.
  yield* sql`CREATE TRIGGER workspace_isolation_fence_capacity BEFORE INSERT ON workspace_isolation_fences
    WHEN NOT EXISTS(SELECT 1 FROM workspace_isolation_fences WHERE thread_id=NEW.thread_id)
      AND (SELECT count(*) FROM workspace_isolation_fences)>=256
    BEGIN SELECT RAISE(ABORT,'Workspace isolation selection capacity reached'); END`;
  yield* sql`CREATE TRIGGER workspace_isolation_fence_purged AFTER UPDATE OF status ON purge_jobs
    WHEN NEW.entity_kind='thread' AND NEW.status='completed' AND OLD.status<>'completed'
    BEGIN DELETE FROM workspace_isolation_fences WHERE thread_id=NEW.entity_id; END`;
});

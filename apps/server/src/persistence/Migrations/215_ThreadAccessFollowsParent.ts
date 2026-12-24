import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Child access follows the parent (child-access-follows-parent plan).
 *
 * - `access_follows_parent`: 1 while a child's access follows its parent, 0 once the user
 *   changed it by hand. Existing rows default to following; the one-time reconcile below
 *   reclassifies children that were changed by hand before this migration.
 * - `thread_access_follow_reconcile`: durable, resumable progress of that one-time reconcile.
 * - A partial index finds a thread's children without scanning every thread.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    ALTER TABLE projection_threads
    ADD COLUMN access_follows_parent INTEGER NOT NULL DEFAULT 1
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_projection_threads_parent_thread_id
    ON projection_threads(parent_thread_id)
    WHERE parent_thread_id IS NOT NULL
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS thread_access_follow_reconcile (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      after_thread_id TEXT NOT NULL,
      completed INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    INSERT INTO thread_access_follow_reconcile (id, after_thread_id, completed, updated_at)
    VALUES (1, '', 0, ${new Date(0).toISOString()})
    ON CONFLICT (id) DO NOTHING
  `;
});

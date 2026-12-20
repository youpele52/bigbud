import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Early installations of 201 recorded worker pickup in delivered_at. That was a
// pre-spawn fence, not evidence that a worker result or its link ever arrived.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{
    name: string;
  }>`SELECT name FROM pragma_table_info('thread_assignment_slots')`;
  const has = (name: string) => columns.some((column) => column.name === name);
  if (!has("claimed_at")) {
    yield* sql`ALTER TABLE thread_assignment_slots ADD COLUMN claimed_at TEXT`;
  }
  if (!has("started_at")) {
    yield* sql`ALTER TABLE thread_assignment_slots ADD COLUMN started_at TEXT
      CHECK (started_at IS NULL OR claimed_at IS NOT NULL)`;
  }
  if (!has("report_ready_at")) {
    yield* sql`ALTER TABLE thread_assignment_slots ADD COLUMN report_ready_at TEXT
      CHECK (report_ready_at IS NULL OR started_at IS NOT NULL)`;
  }

  // Only isolated workers used pre-start delivery. Keep ordinary thread/send
  // receipts intact and leave never-claimed reservations eligible for pickup.
  yield* sql`UPDATE thread_assignment_slots
    SET claimed_at=coalesce(claimed_at,delivered_at), started_at=delivered_at, delivered_at=NULL
    WHERE delivered_at IS NOT NULL AND started_at IS NULL AND report_ready_at IS NULL
      AND json_extract(grants_json,'$[0].operation')='worker-inspect'`;

  yield* sql`CREATE TABLE IF NOT EXISTS workspace_worker_report_outbox (
    assignment_id TEXT PRIMARY KEY NOT NULL REFERENCES thread_assignment_slots(assignment_id) ON DELETE CASCADE,
    report TEXT NOT NULL CHECK(length(report) BETWEEN 1 AND 4096)
  )`;
  // Revised 201 already cleans up in its cancellation trigger. Older databases
  // need the same cleanup without replacing their existing cancellation logic.
  const cleanup = yield* sql`SELECT 1 FROM sqlite_master WHERE type='trigger'
    AND name='thread_assignment_cancel_update' AND sql LIKE '%workspace_worker_report_outbox%'`;
  if (!cleanup.length) {
    yield* sql`CREATE TRIGGER IF NOT EXISTS workspace_worker_discard_report
      AFTER UPDATE OF revision,status ON workspace_tasks
      WHEN OLD.status='active' AND (NEW.revision<>OLD.revision OR NEW.status<>'active') BEGIN
        DELETE FROM workspace_worker_report_outbox WHERE assignment_id IN
          (SELECT assignment_id FROM thread_assignment_slots WHERE parent_task_id=OLD.task_id);
      END`;
  }
});

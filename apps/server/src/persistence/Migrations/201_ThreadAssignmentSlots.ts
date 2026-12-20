import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

// A pending slot is the outbox entry. Recover the payload from the trusted origin or
// a matching replay, never by persisting another copy of a prompt or provider credential.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE thread_assignment_slots (
    assignment_id TEXT PRIMARY KEY NOT NULL,
    backend_id TEXT NOT NULL, parent_task_id TEXT NOT NULL REFERENCES workspace_tasks(task_id) ON DELETE CASCADE, caller_id TEXT NOT NULL,
    origin_json TEXT NOT NULL, clause_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
    parent_revision INTEGER NOT NULL, home_id TEXT NOT NULL, worker_id TEXT NOT NULL,
    grants_json TEXT NOT NULL, payload_digest TEXT NOT NULL,
    source_id TEXT NOT NULL, invocation_id TEXT NOT NULL,
    created_at TEXT NOT NULL, claimed_at TEXT, started_at TEXT, report_ready_at TEXT, delivered_at TEXT,
    CHECK (started_at IS NULL OR claimed_at IS NOT NULL),
    CHECK (report_ready_at IS NULL OR started_at IS NOT NULL),
    UNIQUE(backend_id, parent_task_id, origin_json, clause_id, ordinal)
  )`;
  // Only the bounded output intended for the durable thread lives in this temporary
  // publication outbox. Receipts contain no report, source content or provider secrets.
  yield* sql`CREATE TABLE workspace_worker_report_outbox (
    assignment_id TEXT PRIMARY KEY NOT NULL REFERENCES thread_assignment_slots(assignment_id) ON DELETE CASCADE,
    report TEXT NOT NULL CHECK(length(report) BETWEEN 1 AND 4096)
  )`;
  yield* sql`CREATE INDEX thread_assignment_parent ON thread_assignment_slots(parent_task_id)`;
  yield* sql`CREATE INDEX thread_assignment_pending ON thread_assignment_slots(backend_id, created_at)
    WHERE delivered_at IS NULL`;
  yield* sql`CREATE INDEX thread_assignment_worker ON thread_assignment_slots(backend_id, worker_id)`;
  yield* sql`CREATE TABLE thread_assignment_invocations (
    invocation_key TEXT PRIMARY KEY NOT NULL,
    assignment_id TEXT NOT NULL REFERENCES thread_assignment_slots(assignment_id) ON DELETE CASCADE
  )`;
  yield* sql`CREATE INDEX thread_assignment_alias ON thread_assignment_invocations(assignment_id)`;
  // Cancellation must survive deletion of the parent task. Never cancel a recipient by
  // thread ID alone: the same thread may have unrelated work by the time this is drained.
  yield* sql`CREATE TABLE thread_assignment_cancellations (
    assignment_id TEXT PRIMARY KEY NOT NULL, backend_id TEXT NOT NULL, worker_id TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX thread_assignment_cancel_backend ON thread_assignment_cancellations(backend_id)`;
  yield* sql`CREATE TRIGGER thread_assignment_cancel_update AFTER UPDATE OF revision,status ON workspace_tasks
    WHEN OLD.status='active' AND (NEW.revision<>OLD.revision OR NEW.status<>'active') BEGIN
      DELETE FROM workspace_worker_report_outbox WHERE assignment_id IN
        (SELECT assignment_id FROM thread_assignment_slots WHERE parent_task_id=OLD.task_id);
      INSERT OR IGNORE INTO thread_assignment_cancellations
        SELECT assignment_id,backend_id,worker_id FROM thread_assignment_slots
        WHERE parent_task_id=OLD.task_id AND parent_revision=OLD.revision;
    END`;
  yield* sql`CREATE TRIGGER thread_assignment_cancel_delete BEFORE DELETE ON workspace_tasks
    WHEN OLD.status='active' BEGIN
      INSERT OR IGNORE INTO thread_assignment_cancellations
        SELECT assignment_id,backend_id,worker_id FROM thread_assignment_slots
        WHERE parent_task_id=OLD.task_id AND parent_revision=OLD.revision;
    END`;
});

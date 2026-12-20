import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS workspace_tasks (
 task_id TEXT PRIMARY KEY, backend_id TEXT NOT NULL, thread_id TEXT NOT NULL,
 assignment_id TEXT, revision INTEGER NOT NULL, status TEXT NOT NULL,
 challenge_id TEXT UNIQUE, sequence INTEGER NOT NULL,
 created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
 UNIQUE(backend_id,thread_id,sequence))`;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS workspace_tasks_open ON workspace_tasks(backend_id,thread_id)
 WHERE status IN ('pending','active','waiting','suspended')`;
  yield* sql`CREATE INDEX IF NOT EXISTS workspace_tasks_thread ON workspace_tasks(thread_id)`;
  yield* sql`CREATE TABLE IF NOT EXISTS workspace_task_grants (
 task_id TEXT NOT NULL REFERENCES workspace_tasks ON DELETE CASCADE,
 destination_id TEXT NOT NULL, snapshot TEXT NOT NULL, PRIMARY KEY(task_id,snapshot))`;
  yield* sql`CREATE INDEX IF NOT EXISTS workspace_task_destination ON workspace_task_grants(destination_id,task_id)`;
  yield* sql`CREATE TABLE IF NOT EXISTS workspace_task_turns (
 task_id TEXT NOT NULL REFERENCES workspace_tasks ON DELETE CASCADE,
 backend_id TEXT NOT NULL, thread_id TEXT NOT NULL, revision INTEGER NOT NULL,
 command_id TEXT, message_id TEXT, segment_id TEXT, request_digest TEXT,
 turn_id TEXT NOT NULL, session_epoch TEXT NOT NULL, generation TEXT NOT NULL,
 handle TEXT PRIMARY KEY, native_thread_id TEXT, native_turn_id TEXT,
 created_at INTEGER NOT NULL DEFAULT (unixepoch()),
 UNIQUE(backend_id,thread_id,command_id,message_id,segment_id),
 UNIQUE(backend_id,thread_id,session_epoch,turn_id),
 UNIQUE(backend_id,thread_id,session_epoch,native_thread_id,native_turn_id))`;
  yield* sql`CREATE INDEX IF NOT EXISTS workspace_task_turn_revision ON workspace_task_turns(task_id,revision)`;
  yield* sql`CREATE TABLE IF NOT EXISTS workspace_task_receipts (
 task_id TEXT NOT NULL REFERENCES workspace_tasks ON DELETE CASCADE,
 invocation_id TEXT NOT NULL, snapshot TEXT NOT NULL, digest TEXT NOT NULL,
 revision INTEGER NOT NULL, status TEXT NOT NULL, result_id TEXT,
 created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
 PRIMARY KEY(task_id,invocation_id))`;
  yield* sql`CREATE TRIGGER IF NOT EXISTS workspace_tasks_soft_delete AFTER UPDATE OF deleted_at ON projection_threads
 WHEN NEW.deleted_at IS NOT NULL BEGIN DELETE FROM workspace_tasks WHERE thread_id=NEW.thread_id; END`;
  yield* sql`CREATE TRIGGER IF NOT EXISTS workspace_tasks_delete AFTER DELETE ON projection_threads
 BEGIN DELETE FROM workspace_tasks WHERE thread_id=OLD.thread_id; END`;
});

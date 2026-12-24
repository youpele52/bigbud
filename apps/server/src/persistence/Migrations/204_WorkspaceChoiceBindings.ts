import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // One binding per pending task. The task owns the caller and frozen option snapshots.
  yield* sql`CREATE TABLE IF NOT EXISTS workspace_choice_bindings (
    task_id TEXT PRIMARY KEY REFERENCES workspace_tasks ON DELETE CASCADE,
    revision INTEGER NOT NULL, challenge_id TEXT UNIQUE NOT NULL, destination_id TEXT NOT NULL,
    command_id TEXT UNIQUE NOT NULL, message_id TEXT UNIQUE NOT NULL, created_at TEXT NOT NULL,
    submitted INTEGER NOT NULL DEFAULT 0, deferred_sequence INTEGER)`;
  yield* sql`CREATE TRIGGER IF NOT EXISTS workspace_choice_retire AFTER UPDATE OF revision,status,challenge_id ON workspace_tasks
    WHEN NEW.status <> 'pending' OR NEW.revision <> OLD.revision OR NEW.challenge_id IS NOT OLD.challenge_id
    BEGIN DELETE FROM workspace_choice_bindings WHERE task_id=OLD.task_id; END`;
});

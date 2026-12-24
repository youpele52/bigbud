import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** One durable row per tool update, plus the sessions stopped for it. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE maintenance_operations (
      id TEXT PRIMARY KEY,
      tool TEXT NOT NULL,
      evidence TEXT NOT NULL,
      state TEXT NOT NULL,
      version TEXT,
      manual INTEGER NOT NULL DEFAULT 0 CHECK (manual IN (0, 1)),
      plan TEXT NOT NULL,
      changes TEXT NOT NULL DEFAULT '[]',
      services TEXT NOT NULL DEFAULT '[]',
      services_shared INTEGER NOT NULL DEFAULT 0,
      keeps_old INTEGER NOT NULL DEFAULT 0,
      digest TEXT,
      approved_digest TEXT,
      approval_expires INTEGER,
      cancel_requested INTEGER NOT NULL DEFAULT 0,
      held TEXT,
      waiting TEXT,
      attempt INTEGER NOT NULL DEFAULT 1,
      step_started INTEGER,
      restore INTEGER NOT NULL DEFAULT 0,
      failure TEXT,
      created INTEGER NOT NULL,
      updated INTEGER NOT NULL,
      expires INTEGER NOT NULL
    )
  `;
  yield* sql`
    CREATE UNIQUE INDEX maintenance_operations_active_idx ON maintenance_operations(tool)
    WHERE state NOT IN ('done', 'failed', 'cancelled', 'expired')
  `;
  yield* sql`CREATE INDEX maintenance_operations_updated_idx ON maintenance_operations(updated)`;
  yield* sql`
    CREATE TABLE maintenance_stopped_sessions (
      thread_id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      resume_cursor TEXT NOT NULL,
      operation_id TEXT NOT NULL,
      stopped_at INTEGER NOT NULL
    )
  `;
});

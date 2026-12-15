import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

/** Durable server-only state for Resolve now. Diagnostic text stays outside these tables. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS maintenance_human_model_selections (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    owner TEXT NOT NULL,
    source_event_id TEXT NOT NULL UNIQUE,
    source_command_id TEXT NOT NULL,
    source_thread_id TEXT NOT NULL,
    source_message_id TEXT NOT NULL,
    provider_instance_id TEXT NOT NULL,
    provider_kind TEXT NOT NULL,
    model_selection_json TEXT NOT NULL,
    execution_targets_json TEXT NOT NULL,
    accepted_at TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS maintenance_human_model_latest
    ON maintenance_human_model_selections(owner, sequence DESC)`;
  yield* sql`CREATE TABLE IF NOT EXISTS maintenance_repair_jobs (
    repair_job_id TEXT PRIMARY KEY,
    incident_id TEXT NOT NULL UNIQUE,
    owner TEXT NOT NULL,
    grant_generation INTEGER NOT NULL,
    state TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0,
    model_selection_sequence INTEGER,
    model_selection_json TEXT,
    execution_targets_json TEXT,
    origin_thread_id TEXT,
    child_thread_id TEXT,
    child_project_id TEXT,
    initial_message_id TEXT NOT NULL,
    create_command_id TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    turn_command_id TEXT NOT NULL,
    safe_summary TEXT NOT NULL,
    evidence_digest TEXT NOT NULL,
    started_at TEXT,
    deadline_at TEXT NOT NULL,
    action_count INTEGER NOT NULL DEFAULT 0,
    mutation_count INTEGER NOT NULL DEFAULT 0,
    retry_count INTEGER NOT NULL DEFAULT 0,
    decision_count INTEGER NOT NULL DEFAULT 0,
    decision_inflight INTEGER NOT NULL DEFAULT 0,
    report_id TEXT,
    report_digest TEXT,
    report_event_id TEXT
  )`;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS maintenance_repair_child ON maintenance_repair_jobs(child_thread_id)`;
  yield* sql`CREATE TABLE IF NOT EXISTS maintenance_repair_actions (
    repair_job_id TEXT NOT NULL,
    action_id TEXT NOT NULL,
    action_kind TEXT NOT NULL,
    expected_revision INTEGER NOT NULL,
    state TEXT NOT NULL,
    intent_at TEXT NOT NULL,
    receipt_json TEXT,
    PRIMARY KEY(repair_job_id, action_id),
    FOREIGN KEY(repair_job_id) REFERENCES maintenance_repair_jobs(repair_job_id)
  )`;
  yield* sql`CREATE TABLE IF NOT EXISTS maintenance_report_deliveries (
    incident_id TEXT NOT NULL,
    result_id TEXT NOT NULL,
    owner TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    command_id TEXT NOT NULL UNIQUE,
    activity_id TEXT NOT NULL UNIQUE,
    payload_digest TEXT NOT NULL,
    event_id TEXT,
    event_sequence INTEGER,
    event_json TEXT,
    committed_at TEXT NOT NULL,
    PRIMARY KEY(owner, incident_id, result_id)
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS maintenance_repair_state_deadline
    ON maintenance_repair_jobs(state, deadline_at)`;
});

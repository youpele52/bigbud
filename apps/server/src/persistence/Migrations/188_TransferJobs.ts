import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE transfer_jobs (
      transfer_id TEXT PRIMARY KEY,
      direction TEXT NOT NULL CHECK (direction IN ('upload', 'download')),
      kind TEXT NOT NULL CHECK (kind IN ('agent', 'directSsh', 'browserUpload', 'browserDownload')),
      source_target_id TEXT,
      source_root TEXT,
      source_paths_json TEXT NOT NULL,
      destination_target_id TEXT,
      destination_root TEXT,
      destination_relative TEXT,
      placement TEXT NOT NULL CHECK (placement IN ('tree', 'terminalStaging')),
      state TEXT NOT NULL,
      reason TEXT,
      bytes_total INTEGER NOT NULL DEFAULT 0,
      bytes_done INTEGER NOT NULL DEFAULT 0,
      files_total INTEGER NOT NULL DEFAULT 0,
      files_done INTEGER NOT NULL DEFAULT 0,
      saved_by_delta INTEGER NOT NULL DEFAULT 0,
      warnings_json TEXT NOT NULL DEFAULT '[]',
      published_json TEXT NOT NULL DEFAULT '[]',
      active_files_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX transfer_jobs_state_updated_idx
    ON transfer_jobs (state, updated_at)
  `;
  yield* sql`
    CREATE TABLE transfer_cleanup (
      target_id TEXT NOT NULL,
      transfer_id TEXT NOT NULL,
      queued_at TEXT NOT NULL,
      PRIMARY KEY (target_id, transfer_id)
    )
  `;
});

import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE direct_ssh_upload_resume (
      transfer_id TEXT NOT NULL,
      entry_index INTEGER NOT NULL CHECK (entry_index >= 0),
      stage_path TEXT NOT NULL,
      upload_id TEXT NOT NULL CHECK (length(upload_id) = 32),
      source_size INTEGER NOT NULL CHECK (source_size >= 0),
      source_sha256 TEXT NOT NULL CHECK (length(source_sha256) = 64),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (transfer_id, entry_index)
    )
  `;
});

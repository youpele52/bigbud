import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    ALTER TABLE direct_ssh_upload_resume
    ADD COLUMN phase TEXT NOT NULL DEFAULT 'uploading'
      CHECK (phase IN ('claiming', 'uploading'))
  `;
});

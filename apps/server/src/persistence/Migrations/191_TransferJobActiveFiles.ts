import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ name: string }>`
    SELECT name FROM pragma_table_info('transfer_jobs')
  `;
  if (!columns.some((column) => column.name === "active_files_json")) {
    yield* sql`
      ALTER TABLE transfer_jobs
      ADD COLUMN active_files_json TEXT NOT NULL DEFAULT '[]'
    `;
  }
});

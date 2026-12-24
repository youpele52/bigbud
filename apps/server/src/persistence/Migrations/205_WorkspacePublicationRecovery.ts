import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// A retry pass should scan unresolved mutations, not every successful file read.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE INDEX IF NOT EXISTS workspace_publication_pending
    ON workspace_task_receipts(task_id,invocation_id)
    WHERE status IN ('dispatched','unknown') AND result_id IS NULL
    AND (digest GLOB 'create:v1:*' OR digest GLOB 'copy:create:*')`;
});

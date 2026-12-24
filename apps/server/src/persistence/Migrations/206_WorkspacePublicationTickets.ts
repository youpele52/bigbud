import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// One stage fence per dispatched operation. The outbox survives pruning a
// completed task, but never stores its handle, prompt or file contents.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE workspace_publication_tickets (
    task_id TEXT NOT NULL, invocation_id TEXT NOT NULL, revision INTEGER NOT NULL,
    backend_id TEXT NOT NULL, snapshot TEXT NOT NULL, digest TEXT NOT NULL,
    ticket TEXT NOT NULL UNIQUE, version TEXT NOT NULL, size INTEGER NOT NULL,
    settled INTEGER NOT NULL DEFAULT 0 CHECK(settled IN (0,1)),
    PRIMARY KEY(task_id,invocation_id))`;
  yield* sql`CREATE INDEX workspace_publication_retire ON workspace_publication_tickets(backend_id,ticket) WHERE settled=1`;
  // Runs in the SAME transaction as settlement (live ACK, journal replay or
  // owner-status recovery). A rollback cannot expose a retireable ticket.
  yield* sql`CREATE TRIGGER workspace_publication_settled AFTER UPDATE OF status ON workspace_task_receipts
    WHEN NEW.status='succeeded' AND OLD.status IN ('dispatched','unknown') AND NEW.result_id IS NOT NULL
    BEGIN UPDATE workspace_publication_tickets SET settled=1
      WHERE task_id=NEW.task_id AND invocation_id=NEW.invocation_id AND revision=NEW.revision
        AND snapshot=NEW.snapshot AND digest=NEW.digest
        AND (NEW.result_id=version OR (NEW.digest GLOB 'copy:create:*' AND NEW.result_id='scoped-copy:ack:v1:'||version)); END`;
  yield* sql`CREATE TRIGGER workspace_publication_forget AFTER DELETE ON workspace_task_receipts
    BEGIN DELETE FROM workspace_publication_tickets WHERE task_id=OLD.task_id
      AND invocation_id=OLD.invocation_id AND settled=0; END`;
});

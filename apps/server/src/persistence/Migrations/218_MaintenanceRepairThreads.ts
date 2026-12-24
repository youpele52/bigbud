import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Repair threads replace the old isolated repair. Its queued jobs no longer have a handler, and a
 * repair it left unfinished goes back to the user, who gets a prepared thread instead.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`ALTER TABLE maintenance_incidents ADD COLUMN failure_key TEXT`;
      yield* sql`ALTER TABLE maintenance_incidents ADD COLUMN facts TEXT`;
      yield* sql`ALTER TABLE maintenance_incidents ADD COLUMN repair_mode TEXT
        CHECK (repair_mode IN ('draft', 'auto'))`;
      yield* sql`ALTER TABLE maintenance_incidents ADD COLUMN thread_id TEXT`;
      yield* sql`ALTER TABLE maintenance_incidents ADD COLUMN sent_at INTEGER`;
      yield* sql`ALTER TABLE maintenance_incidents ADD COLUMN checked_turn TEXT`;
      // The database, not the sender, guarantees one automatic send per failure.
      yield* sql`CREATE UNIQUE INDEX maintenance_incidents_auto_send_idx
        ON maintenance_incidents(failure_key) WHERE repair_mode = 'auto'`;
      yield* sql`CREATE UNIQUE INDEX maintenance_incidents_thread_idx
        ON maintenance_incidents(thread_id) WHERE thread_id IS NOT NULL`;
      yield* sql`UPDATE delivery_jobs SET state = 'parked', lease = NULL, expires = NULL
        WHERE owner = 'local-profile' AND kind IN ('repair', 'report')
          AND state IN ('ready', 'leased')`;
      yield* sql`UPDATE maintenance_repair_jobs SET state = 'blocked'
        WHERE state IN ('claimed', 'creating', 'running', 'waiting')`;
      yield* sql`UPDATE maintenance_incidents
        SET state = 'blocked', child = NULL, detail = 'The earlier repair did not finish.'
        WHERE state IN ('repairing', 'waiting')`;
    }),
  );
});

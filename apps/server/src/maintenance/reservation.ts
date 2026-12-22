import type { SqlClient } from "effect/sql/SqlClient";

/** Work that a restart or replacement of bigbud itself must not interrupt or run beside. */
export function competingWork(sql: SqlClient) {
  return sql`SELECT 1 FROM transfer_jobs WHERE state NOT IN ('done','doneWithWarnings','failed','cancelled','expired')
 UNION ALL SELECT 1 FROM maintenance_operations
   WHERE state IN ('refreshing','snapshotting','installing','verifying','restarting_service','reconnecting')
 UNION ALL SELECT 1 FROM delivery_jobs WHERE state='leased' LIMIT 1`;
}

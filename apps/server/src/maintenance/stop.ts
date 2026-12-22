import { maintenancePolicy } from "./policy.ts";
import * as Effect from "effect/Effect";
import type { SqlClient } from "effect/sql/SqlClient";
import { maintenanceOwner } from "./events.ts";

export const stopMessage =
  "Maintenance writes are paused by the system. Notifications and verification remain available.";

export const revokeMaintenanceWrites = Effect.fn("maintenance.revokeWrites")(function* (
  sql: SqlClient,
) {
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const parked =
        yield* sql`UPDATE delivery_jobs SET state='parked',lease=NULL,expires=NULL WHERE owner=${maintenanceOwner} AND kind='update' AND state IN ('ready','leased') AND NOT EXISTS(SELECT 1 FROM maintenance_receipts WHERE id=delivery_jobs.id AND phase NOT IN ('retry-1','retry-2')) RETURNING id`;
      if (parked.length) {
        const policy = maintenancePolicy(sql);
        const state = yield* policy.read;
        yield* policy.write(state.revision, state.policy);
      }
    }),
  );
});

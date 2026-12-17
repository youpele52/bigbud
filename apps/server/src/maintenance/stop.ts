import { fingerprint } from "./inventory.ts";
import { maintenancePolicy } from "./policy.ts";
import * as Effect from "effect/Effect";
import type { SqlClient } from "effect/unstable/sql/SqlClient";
import { maintenanceOwner } from "./events.ts";

export const stopMessage =
  "Maintenance writes are paused by the system. Notifications and verification remain available.";

export const revokeMaintenanceWrites = Effect.fn("maintenance.revokeWrites")(function* (
  sql: SqlClient,
) {
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const running = yield* sql<{
        id: string;
      }>`SELECT i.id FROM maintenance_incidents i JOIN maintenance_repair_jobs j ON j.incident_id=i.id WHERE j.report_id IS NULL AND j.state='running' AND i.state='repairing' AND i.installation IN ('desktop','copilot') AND i.expires>${Date.now()}`;
      for (const row of running) {
        const [receipt] =
          yield* sql`SELECT 1 FROM maintenance_receipts WHERE id=${fingerprint("retry", row.id)} AND phase IN ('verified','intent','started','staged','uncertain')`;
        if (!receipt) continue;
        yield* sql`UPDATE maintenance_repair_jobs SET state='waiting',grant_generation=grant_generation+1 WHERE incident_id=${row.id}`;
        yield* sql`UPDATE maintenance_incidents SET state='waiting',detail='Awaiting read-only verification.' WHERE id=${row.id}`;
      }
      yield* sql`UPDATE maintenance_repair_jobs SET state='blocked',grant_generation=grant_generation+1 WHERE report_id IS NULL AND state IN ('claimed','creating','running')`;
      yield* sql`UPDATE maintenance_incidents SET state='blocked',detail=${stopMessage} WHERE state='repairing' AND NOT EXISTS (SELECT 1 FROM maintenance_repair_jobs j WHERE j.incident_id=maintenance_incidents.id AND j.report_id IS NOT NULL)`;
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

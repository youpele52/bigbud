import type { SqlClient } from "effect/unstable/sql/SqlClient";
import { maintenanceOwner } from "./events.ts";

// A repair may exclude itself from the idle check only while its brokered retry owns a live lease.
export function competingWork(sql: SqlClient, operationId?: string) {
  const id = operationId ?? null;
  const now = Date.now();
  return sql`SELECT 1 FROM transfer_jobs WHERE state NOT IN ('done','doneWithWarnings','failed','cancelled','expired')
 UNION ALL SELECT 1 FROM maintenance_incidents i WHERE i.state='repairing' AND NOT EXISTS (
   SELECT 1 FROM maintenance_repair_jobs j JOIN delivery_jobs d ON d.owner=j.owner AND d.id=${id}
   JOIN maintenance_repair_actions a ON a.repair_job_id=j.repair_job_id
   WHERE j.incident_id=i.id AND j.owner=${maintenanceOwner} AND j.state='running' AND j.grant_generation=1
   AND j.deadline_at>${new Date(now).toISOString()} AND i.expires>${now} AND j.retry_count=1
   AND a.action_kind='retry_original_transaction' AND a.state='dispatching'
   AND d.kind='repair' AND d.id='repair:'||i.id AND d.state='leased' AND d.expires>${now}
 )
 UNION ALL SELECT 1 FROM delivery_jobs WHERE state='leased' AND
 (${id} IS NULL OR owner<>${maintenanceOwner} OR id<>${id} OR kind NOT IN ('update','repair')) LIMIT 1`;
}

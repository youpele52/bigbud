import * as Effect from "effect/Effect";
import type { SqlClient } from "effect/unstable/sql/SqlClient";
import { maintenanceOwner } from "./events.ts";
import { fingerprint } from "./inventory.ts";

export const stagedDesktopOperation = Effect.fn("maintenance.stagedDesktopOperation")(function* (
  sql: SqlClient,
  version: string | null,
  evidence: string,
) {
  if (!version) return undefined;
  const [receipt] = yield* sql<{
    id: string;
  }>`SELECT r.id FROM maintenance_receipts r JOIN delivery_jobs j ON j.id=r.id
 WHERE j.owner=${maintenanceOwner} AND j.kind='update' AND r.phase='staged' AND r.version=${version}
 AND json_extract(j.payload,'$.id')='desktop' AND json_extract(j.payload,'$.evidence')=${evidence}
 AND json_extract(j.payload,'$.version')=${version} ORDER BY r.updated DESC LIMIT 1`;
  if (receipt) return receipt.id;
  const waiting = yield* sql<{
    id: string;
  }>`SELECT i.id FROM maintenance_incidents i JOIN maintenance_repair_jobs j ON j.incident_id=i.id
 WHERE i.state='waiting' AND j.state='waiting' AND i.installation='desktop' AND i.expires>${Date.now()}
 AND json_extract(i.evidence,'$.version')=${version} AND json_extract(i.evidence,'$.owner')=${evidence} ORDER BY i.created DESC LIMIT 1`;
  const repair = waiting[0];
  if (!repair) return undefined;
  const [retry] =
    yield* sql`SELECT 1 FROM maintenance_receipts WHERE id=${fingerprint("retry", repair.id)} AND phase='staged' AND version=${version}`;
  return retry ? `repair:${repair.id}` : undefined;
});

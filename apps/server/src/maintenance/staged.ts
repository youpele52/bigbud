import * as Effect from "effect/Effect";
import type { SqlClient } from "effect/sql/SqlClient";
import { maintenanceOwner } from "./events.ts";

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
  return receipt?.id;
});

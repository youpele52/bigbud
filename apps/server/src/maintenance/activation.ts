import { activeVersionVerified } from "./health.ts";
import * as Effect from "effect/Effect";
import type { DeliveryHandler } from "../delivery/dispatcher.ts";
import { fingerprint } from "./inventory.ts";
import type { Owner } from "./owner.ts";
import { getSelected } from "./operations.ts";
import { loadRepairJob } from "./repair/Repair.persistence.ts";
import { deliverMaintenanceReport } from "./repair/Repair.report.ts";

// A staged patch may become active long after the diagnostic thread stops.
// This consumer has no provider or installer capability and cannot renew a grant.
type Waiting = { id: string; installation: string; expected: string; owner: string };
function pending(owner: Owner, id: string | null = null) {
  return owner.sql<Waiting>`SELECT id,installation,json_extract(evidence,'$.version') AS expected,
 json_extract(evidence,'$.owner') AS owner FROM maintenance_incidents
 WHERE state='waiting' AND expires>${Date.now()} AND installation IN ('desktop','copilot')
 AND evidence IS NOT NULL AND (${id} IS NULL OR id=${id}) ORDER BY created LIMIT 100`;
}
async function verified(owner: Owner, row: Waiting) {
  const current = await getSelected(owner, row.installation);
  if (
    !current ||
    !row.expected ||
    current.evidence !== row.owner ||
    current.program.installed !== row.expected
  )
    return false;
  return activeVersionVerified(owner, current, row.expected);
}
export async function collectActivations(owner: Owner) {
  for (const row of await Effect.runPromise(pending(owner))) {
    if (await verified(owner, row))
      await Effect.runPromise(
        owner.events.store.enqueue(
          fingerprint("activation", row.id),
          "report",
          JSON.stringify({ id: row.id }),
          Date.now(),
        ),
      );
  }
}
export function reportHandler(owner: Owner): DeliveryHandler {
  return async (delivery, valid) => {
    const { id } = JSON.parse(delivery.payload) as { id: string };
    if (delivery.id !== fingerprint("activation", id)) return "permanent_failure";
    const [row] = await Effect.runPromise(pending(owner, id));
    if (!row) return "delivered";
    const job = await Effect.runPromise(loadRepairJob(owner.sql, id));
    if (!job || job.state !== "waiting") return "permanent_failure";
    if (!(await verified(owner, row)) || !(await valid())) return "deferred";
    const receiptIds = [fingerprint("verified", id, row.expected)];
    await Effect.runPromise(
      deliverMaintenanceReport({
        sql: owner.sql,
        engine: owner.orchestrationEngine,
        job,
        verification: {
          revision: 0,
          outcome: "verified-resolved",
          receiptIds,
          factCodes: ["verified-installation"],
        },
        receiptIds,
        actionCode: "transaction.retried",
        verificationOnly: true,
      }),
    );
    await Effect.runPromise(
      owner.events.publish({
        id: `activated:${id}`,
        installationId: row.installation,
        type: "success",
        title: "Repair verified",
        description: `The new version is active: ${row.expected}.`,
        timestamp: Date.now(),
      }),
    );
    return "delivered";
  };
}

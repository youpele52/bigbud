import { activeVersionVerified } from "./health.ts";
import * as Effect from "effect/Effect";
import type { DeliveryHandler } from "../delivery/dispatcher.ts";
import type { Job } from "../delivery/store.ts";
import { fingerprint } from "./inventory.ts";
import type { Owner } from "./owner.ts";
import { getSelected } from "./operations.ts";
import { loadRepairJob } from "./repair/Repair.persistence.ts";
import {
  dispatchMaintenanceReportIntent,
  deliverMaintenanceReport,
} from "./repair/Repair.report.ts";
import { isMaintenanceReportIntent, repairReportJobId } from "./repair/Repair.report.intent.ts";

// A staged patch may become active long after the diagnostic thread stops.
// This consumer has no provider or installer capability and cannot renew a grant.
type Waiting = { id: string; installation: string; expected: string; owner: string };
function pending(owner: Owner, id: string | null = null) {
  return owner.sql<Waiting>`SELECT id,installation,json_extract(evidence,'$.version') AS expected,
 json_extract(evidence,'$.owner') AS owner FROM maintenance_incidents
 WHERE state='waiting' AND NOT EXISTS(SELECT 1 FROM maintenance_repair_jobs j WHERE j.incident_id=maintenance_incidents.id AND j.report_id IS NOT NULL) AND expires>${Date.now()} AND installation IN ('desktop','copilot')
 AND evidence IS NOT NULL AND (${id} IS NULL OR id=${id}) ORDER BY created LIMIT 100`;
}
async function failedRetry(owner: Owner, row: Waiting) {
  if (row.installation !== "copilot") return false;
  const [failed] = await Effect.runPromise(
    owner.sql`SELECT 1 FROM maintenance_copilot_retries WHERE incident_id=${row.id} AND failed=1`,
  );
  return !!failed;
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
    if ((await failedRetry(owner, row)) || (await verified(owner, row)))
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

const terminalNotice = (owner: Owner, id: string, state: string) =>
  owner.events.publish({
    id: `result:${id}`,
    installationId: "repair",
    type: state === "resolved" ? "success" : state === "waiting" ? "info" : "warning",
    timestamp: Date.now(),
    title:
      state === "resolved"
        ? "Repair verified"
        : state === "waiting"
          ? "Repair awaiting activation"
          : "Repair needs attention",
    description: "See Maintenance for details.",
  });

async function handleActivation(owner: Owner, job: Job, valid: () => Promise<boolean>) {
  const { id } = JSON.parse(job.payload) as { id: string };
  if (job.id !== fingerprint("activation", id)) return "permanent_failure" as const;
  const [row] = await Effect.runPromise(pending(owner, id));
  if (!row) return "delivered" as const;
  const repair = await Effect.runPromise(loadRepairJob(owner.sql, id));
  if (!repair || repair.state !== "waiting") return "permanent_failure" as const;
  const failed = await failedRetry(owner, row);
  if ((!failed && !(await verified(owner, row))) || !(await valid())) return "deferred" as const;
  const receiptIds = failed ? [] : [fingerprint("verified", id, row.expected)];
  const result = await Effect.runPromise(
    deliverMaintenanceReport({
      sql: owner.sql,
      engine: owner.orchestrationEngine,
      job: repair,
      verification: {
        revision: 0,
        outcome: failed ? "unresolved" : "verified-resolved",
        receiptIds,
        factCodes: failed ? ["retry-failed"] : ["verified-installation"],
      },
      receiptIds,
      actionCode: "transaction.retried",
      verificationOnly: true,
    }),
  );
  if (!("queued" in result))
    await Effect.runPromise(terminalNotice(owner, id, failed ? "blocked" : "resolved"));
  // The intent has its own durable report job, independent of this activation lease.
  return "delivered" as const;
}

async function handleReportIntent(owner: Owner, job: Job, valid: () => Promise<boolean>) {
  let intent: unknown;
  try {
    intent = JSON.parse(job.payload);
  } catch {
    return "permanent_failure" as const;
  }
  if (!isMaintenanceReportIntent(intent) || job.id !== repairReportJobId(intent.incidentId))
    return "permanent_failure" as const;
  if (!(await valid())) return "deferred" as const;
  const [receipt] = await Effect.runPromise(owner.sql<{
    readonly threadId: string;
    readonly resultId: string;
    readonly state: string;
  }>`SELECT report.thread_id AS "threadId", report.result_id AS "resultId",
      incident.state AS state
    FROM maintenance_report_deliveries report
    JOIN maintenance_incidents incident ON incident.id=report.incident_id
    WHERE report.owner='local-profile' AND report.incident_id=${intent.incidentId}`);
  if (receipt) {
    if (receipt.threadId !== intent.threadId || receipt.resultId !== intent.resultId)
      return "permanent_failure" as const;
    await Effect.runPromise(terminalNotice(owner, intent.incidentId, receipt.state));
    return "delivered" as const;
  }
  const repair = await Effect.runPromise(loadRepairJob(owner.sql, intent.incidentId));
  if (repair && ["resolved", "blocked", "unresolved", "cancelled"].includes(repair.state)) {
    const [disposition] = await Effect.runPromise(
      owner.sql`SELECT 1 FROM maintenance_incidents WHERE id=${intent.incidentId} AND state IN ('cancelled','dismissed','resolved','blocked')`,
    );
    if (!disposition) return "permanent_failure";
    await Effect.runPromise(terminalNotice(owner, intent.incidentId, repair.state));
    return "delivered" as const;
  }
  if (
    !repair ||
    repair.state !== (intent.verificationOnly ? "waiting" : "running") ||
    repair.originThreadId?.toString() !== intent.threadId
  )
    return "permanent_failure" as const;
  try {
    await Effect.runPromise(
      dispatchMaintenanceReportIntent({
        sql: owner.sql,
        engine: owner.orchestrationEngine,
        job: repair,
        intent,
        valid,
      }),
    );
    if (!(await valid())) return "deferred" as const;
    const [status] = await Effect.runPromise(owner.sql<{ readonly state: string }>`
      SELECT state FROM maintenance_incidents WHERE id=${intent.incidentId}
    `);
    await Effect.runPromise(terminalNotice(owner, intent.incidentId, status?.state ?? "blocked"));
    return "delivered" as const;
  } catch {
    // Dispatch may have committed before its reply was lost. Retry the stable command;
    // orchestration receipts deduplicate it without re-appending the activity.
    return "transient_failure" as const;
  }
}

export function reportHandler(owner: Owner): DeliveryHandler {
  return async (job, valid) => {
    let payload: unknown;
    try {
      payload = JSON.parse(job.payload);
    } catch {
      return "permanent_failure";
    }
    if (
      payload &&
      typeof payload === "object" &&
      "kind" in payload &&
      payload.kind === "repair-report"
    )
      return handleReportIntent(owner, job, valid);
    return handleActivation(owner, job, valid);
  };
}

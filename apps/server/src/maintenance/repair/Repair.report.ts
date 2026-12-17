import { maintenanceResultSummary as reportSummary } from "@bigbud/shared/maintenance.result";
import { EventId } from "@bigbud/contracts/core/baseSchemas";
import { Effect } from "effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

import { getOrchestrationThread } from "../../orchestration/Services/OrchestrationEngine.ts";
import type { OrchestrationEngineShape } from "../../orchestration/Services/OrchestrationEngine.ts";
import { makeMaintenanceResultActivity } from "../../orchestration/MaintenanceResultActivity.ts";
import type {
  ClaimedRepairJob,
  MaintenanceRepairReportInput,
  MaintenanceRepairVerification,
} from "./Repair.types.ts";
import {
  isMaintenanceReportIntent,
  makeReportIntent,
  persistReportIntent,
  reportCommandId,
  reportThreadId,
  type MaintenanceReportIntent,
} from "./Repair.report.intent.ts";

export const transitionRepairState = Effect.fn("transitionRepairState")(function* (
  sql: SqlClient.SqlClient,
  job: ClaimedRepairJob,
  outcome: MaintenanceRepairVerification["outcome"],
  verificationOnly = false,
) {
  const state =
    outcome === "verified-resolved"
      ? "resolved"
      : outcome === "waiting-for-activation"
        ? "waiting"
        : "blocked";
  const expectedState = verificationOnly ? "waiting" : "repairing";
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const jobUpdate = yield* sql`
        UPDATE maintenance_repair_jobs SET state = ${state}
        WHERE repair_job_id = ${job.repairJobId} AND state = ${verificationOnly ? "waiting" : "running"}
          AND EXISTS (
            SELECT 1 FROM maintenance_incidents incident
            WHERE incident.id = ${job.repairJobId} AND incident.state = ${expectedState}
          ) RETURNING repair_job_id
      `;
      if (jobUpdate.length === 0)
        return yield* Effect.fail(new Error("Repair job authority is no longer active."));
      const incidentUpdate = yield* sql`
        UPDATE maintenance_incidents SET state = ${state}, child = ${job.childId}, detail = ${reportSummary(outcome)}
        WHERE id = ${job.repairJobId} AND state = ${expectedState} RETURNING id
      `;
      if (incidentUpdate.length === 0)
        return yield* Effect.fail(new Error("Repair incident is no longer active."));
    }),
  );
});

export const deliverMaintenanceReport = Effect.fn("deliverMaintenanceReport")(function* (
  input: MaintenanceRepairReportInput,
) {
  const { job, verification } = input;
  if (!job.originThreadId || verification.outcome === "waiting-for-activation") {
    yield* transitionRepairState(input.sql, job, verification.outcome, input.verificationOnly);
    return { delivered: false, outcome: verification.outcome } as const;
  }
  const origin = yield* getOrchestrationThread(input.engine, job.originThreadId);
  if (
    !origin ||
    origin.deletedAt !== null ||
    origin.deletingAt !== null ||
    origin.archivedAt !== null
  ) {
    yield* transitionRepairState(input.sql, job, verification.outcome, input.verificationOnly);
    return { delivered: false, outcome: verification.outcome } as const;
  }
  const incident = yield* input.sql<{ readonly created: number }>`
    SELECT created FROM maintenance_incidents WHERE id = ${job.repairJobId}
  `;
  const createdAt = new Date(incident[0]?.created ?? Date.now()).toISOString();
  const intent = makeReportIntent({
    job,
    verification,
    receiptIds: input.receiptIds,
    actionCode: input.actionCode,
    summary: reportSummary(verification.outcome, input.actionCode),
    createdAt,
    ...(input.verificationOnly !== undefined ? { verificationOnly: input.verificationOnly } : {}),
  });
  if (!isMaintenanceReportIntent(intent))
    return yield* Effect.fail(new Error("Maintenance report intent is not safely serializable."));
  yield* input.sql.withTransaction(
    Effect.gen(function* () {
      const authority = yield* input.sql<{
        readonly incidentState: string;
        readonly jobState: string;
      }>`
        SELECT incident.state AS "incidentState", job.state AS "jobState"
        FROM maintenance_incidents incident
        JOIN maintenance_repair_jobs job ON job.repair_job_id=incident.id
        WHERE incident.id=${job.repairJobId} AND job.origin_thread_id=${job.originThreadId}
      `;
      const expectedState = input.verificationOnly ? "waiting" : "repairing";
      const expectedJobState = input.verificationOnly ? "waiting" : "running";
      if (
        authority[0]?.incidentState !== expectedState ||
        authority[0]?.jobState !== expectedJobState
      )
        return yield* Effect.fail(new Error("Maintenance report authority is no longer active."));
      yield* persistReportIntent(input.sql, intent);
      yield* input.sql`UPDATE maintenance_repair_jobs SET report_id=${intent.resultId}, grant_generation=grant_generation+1 WHERE repair_job_id=${job.repairJobId} AND report_id IS NULL`;
    }),
  );
  return { delivered: false, outcome: verification.outcome, queued: true } as const;
});

export const dispatchMaintenanceReportIntent = Effect.fn("dispatchMaintenanceReportIntent")(
  function* (input: {
    readonly sql: SqlClient.SqlClient;
    readonly engine: OrchestrationEngineShape;
    readonly job: ClaimedRepairJob;
    readonly intent: MaintenanceReportIntent;
    readonly valid: () => Promise<boolean>;
  }) {
    const { intent, job } = input;
    if (!isMaintenanceReportIntent(intent) || intent.incidentId !== job.repairJobId)
      return yield* Effect.fail(new Error("Maintenance report intent is invalid."));
    if (!job.originThreadId || job.originThreadId !== intent.threadId)
      return yield* Effect.fail(new Error("Maintenance report origin binding changed."));
    const incident = yield* input.sql<{ readonly state: string }>`
      SELECT state FROM maintenance_incidents WHERE id = ${intent.incidentId}
    `;
    if (incident[0]?.state !== (intent.verificationOnly ? "waiting" : "repairing"))
      return yield* Effect.fail(new Error("Maintenance report authority is no longer active."));
    const origin = yield* getOrchestrationThread(input.engine, job.originThreadId);
    if (
      !origin ||
      origin.deletedAt !== null ||
      origin.deletingAt !== null ||
      origin.archivedAt !== null
    ) {
      yield* transitionRepairState(input.sql, job, intent.outcome, intent.verificationOnly);
      return { delivered: false, outcome: intent.outcome } as const;
    }
    if (!(yield* Effect.promise(input.valid)))
      return yield* Effect.fail(new Error("Maintenance report delivery lease is no longer valid."));
    const activity = makeMaintenanceResultActivity({
      incidentId: intent.incidentId,
      resultId: intent.resultId,
      outcome: intent.outcome,
      causeCode: intent.causeCode,
      actionCode: intent.actionCode,
      receiptIds: intent.receiptIds,
      summary: intent.summary,
      childId: intent.childId,
      ...(intent.verificationOnly ? { verificationOnly: true } : {}),
      threadId: reportThreadId(intent),
      createdAt: intent.createdAt,
    });
    yield* input.engine.dispatch({
      type: "thread.activity.append",
      commandId: reportCommandId(intent),
      threadId: reportThreadId(intent),
      activity,
      createdAt: intent.createdAt,
    });
    const rows = input.engine.readEventsByCommandId
      ? yield* input.engine.readEventsByCommandId(reportCommandId(intent))
      : [];
    const event = rows.find(
      (row) => row.type === "thread.activity-appended" && row.payload.activity.id === activity.id,
    );
    if (!event)
      return yield* Effect.fail(
        new Error("Maintenance report commit receipt could not be confirmed."),
      );
    const receipt = yield* input.sql<{ readonly eventId: string; readonly eventSequence: number }>`
      SELECT event_id AS "eventId", event_sequence AS "eventSequence"
      FROM maintenance_report_deliveries
      WHERE owner = 'local-profile' AND incident_id = ${intent.incidentId}
        AND result_id = ${intent.resultId}
    `;
    if (receipt[0]?.eventId !== event.eventId || receipt[0].eventSequence !== event.sequence)
      return yield* Effect.fail(
        new Error("Maintenance report destination receipt does not match."),
      );
    return {
      delivered: true,
      outcome: intent.outcome,
      eventId: EventId.makeUnsafe(event.eventId),
    } as const;
  },
);

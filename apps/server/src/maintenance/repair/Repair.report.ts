import { CommandId, EventId } from "@bigbud/contracts/core/baseSchemas";
import { Effect } from "effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

import { getOrchestrationThread } from "../../orchestration/Services/OrchestrationEngine.ts";
import { makeMaintenanceResultActivity } from "../../orchestration/MaintenanceResultActivity.ts";
import type {
  ClaimedRepairJob,
  MaintenanceRepairReportInput,
  MaintenanceRepairVerification,
} from "./Repair.types.ts";
import { stableRepairId } from "./Repair.validation.ts";

const reportSummary = (outcome: MaintenanceRepairVerification["outcome"]) => {
  switch (outcome) {
    case "verified-resolved":
      return "Repair completed and health was verified.";
    case "waiting-for-activation":
      return "The repair is waiting for activation before it can be verified.";
    case "blocked":
      return "The repair could not continue safely. Review Maintenance for the next step.";
    case "unresolved":
      return "The repair outcome could not be verified. Review Maintenance before retrying.";
  }
};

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
  const resultId = `repair-result-${stableRepairId("report", `${job.repairJobId}:${verification.outcome}`)}`;
  const createdAt = new Date().toISOString();
  const activity = makeMaintenanceResultActivity({
    incidentId: job.repairJobId,
    resultId,
    outcome: verification.outcome,
    causeCode: "unknown",
    actionCode: input.actionCode,
    receiptIds: input.receiptIds.slice(0, 8),
    summary: reportSummary(verification.outcome),
    childId: job.childId,
    ...(input.verificationOnly ? { verificationOnly: true } : {}),
    threadId: job.originThreadId,
    createdAt,
  });
  const commandId = CommandId.makeUnsafe(
    `server:maintenance:report:${stableRepairId("report-command", `${job.repairJobId}:${resultId}`)}`,
  );
  yield* input.engine.dispatch({
    type: "thread.activity.append",
    commandId,
    threadId: job.originThreadId,
    activity,
    createdAt,
  });
  const eventRows = input.engine.readEventsByCommandId
    ? yield* input.engine.readEventsByCommandId(commandId)
    : [];
  const event = eventRows.find(
    (row) => row.type === "thread.activity-appended" && row.payload.activity.id === activity.id,
  );
  if (!event) {
    return yield* Effect.fail(
      new Error("Maintenance report commit receipt could not be confirmed."),
    );
  }
  const receipt = yield* input.sql<{ readonly eventId: string; readonly eventSequence: number }>`
    SELECT event_id AS "eventId", event_sequence AS "eventSequence"
    FROM maintenance_report_deliveries
    WHERE owner = 'local-profile' AND incident_id = ${job.repairJobId}
      AND result_id = ${resultId}
  `;
  if (receipt[0]?.eventId !== event.eventId || receipt[0].eventSequence !== event.sequence) {
    return yield* Effect.fail(new Error("Maintenance report destination receipt does not match."));
  }
  return {
    delivered: true,
    outcome: verification.outcome,
    eventId: EventId.makeUnsafe(event.eventId),
  } as const;
});

import type { OrchestrationEvent } from "@bigbud/contracts";
import { ModelSelection } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

import { validateMaintenanceResultPayload } from "../../orchestration/MaintenanceResultActivity.ts";
import { decodeEventCompat, inferActorKind } from "./OrchestrationEventStore.utils.ts";

const OWNER = "local-profile";

export interface MaintenanceReportIdentity {
  readonly incidentId: string;
  readonly commandId: string;
  readonly resultId: string;
  readonly digest: string;
  readonly threadId: string;
  readonly activityId: string;
  readonly outcome: "verified-resolved" | "waiting-for-activation" | "blocked" | "unresolved";
  readonly summary: string;
  readonly verificationOnly: boolean;
}

/** Only an explicit selection on a client-actor accepted turn is model-use evidence. */
export function recordAcceptedHumanModelSelection(
  sql: SqlClient.SqlClient,
  event: OrchestrationEvent,
) {
  if (event.type !== "thread.turn-start-requested" || inferActorKind(event) !== "client") {
    return Effect.void;
  }
  return Effect.gen(function* () {
    const payload = event.payload as {
      readonly threadId?: unknown;
      readonly messageId?: unknown;
      readonly modelSelection?: unknown;
    };
    if (
      typeof payload.threadId !== "string" ||
      typeof payload.messageId !== "string" ||
      !Schema.is(ModelSelection)(payload.modelSelection) ||
      event.commandId === null
    ) {
      return;
    }
    const thread = yield* sql<{
      readonly providerRuntimeExecutionTargetId: string | null;
      readonly workspaceExecutionTargetId: string | null;
      readonly executionTargetId: string | null;
    }>`
      SELECT provider_runtime_execution_target_id AS "providerRuntimeExecutionTargetId",
        workspace_execution_target_id AS "workspaceExecutionTargetId",
        execution_target_id AS "executionTargetId"
      FROM projection_threads WHERE thread_id = ${payload.threadId} AND deleted_at IS NULL
    `;
    const targets = thread[0];
    if (!targets) return;
    const selection = payload.modelSelection;
    const providerInstanceId =
      selection.provider +
      ("subProviderID" in selection ? `:${selection.subProviderID ?? ""}` : "");
    yield* sql`
      INSERT INTO maintenance_human_model_selections (
        owner, source_event_id, source_command_id, source_thread_id, source_message_id,
        provider_instance_id, provider_kind, model_selection_json, execution_targets_json, accepted_at
      ) VALUES (
        ${OWNER}, ${event.eventId}, ${event.commandId}, ${payload.threadId}, ${payload.messageId},
        ${providerInstanceId}, ${selection.provider}, ${JSON.stringify(selection)},
        ${JSON.stringify(targets)}, ${event.occurredAt}
      ) ON CONFLICT(source_event_id) DO NOTHING
    `;
  });
}

export function maintenanceReportIdentity(event: unknown): MaintenanceReportIdentity | null {
  if (!event || typeof event !== "object" || Array.isArray(event)) return null;
  const candidate = event as Record<string, unknown>;
  if (candidate.type !== "thread.activity-appended" || typeof candidate.commandId !== "string")
    return null;
  const aggregateId = candidate.aggregateId;
  const payload = candidate.payload;
  if (
    typeof aggregateId !== "string" ||
    !payload ||
    typeof payload !== "object" ||
    Array.isArray(payload)
  )
    return null;
  const activity = (payload as Record<string, unknown>).activity;
  if (!activity || typeof activity !== "object" || Array.isArray(activity)) return null;
  const activityRecord = activity as Record<string, unknown>;
  if (activityRecord.kind !== "maintenance.result") return null;
  if (!candidate.commandId.startsWith("server:maintenance:report:")) {
    throw new Error("Maintenance result activity requires a server report command.");
  }
  if (typeof activityRecord.id !== "string")
    throw new Error("Missing maintenance activity identity");
  const checked = {
    threadId: aggregateId,
    activityId: activityRecord.id,
    payload: activityRecord.payload,
  };
  if (!validateMaintenanceResultPayload(checked))
    throw new Error("Invalid maintenance result activity payload.");
  const result = checked.payload;
  return {
    incidentId: result.incidentId,
    commandId: candidate.commandId,
    resultId: result.resultId,
    digest: result.digest,
    threadId: aggregateId,
    activityId: activityRecord.id,
    outcome: result.outcome,
    summary: result.summary,
    verificationOnly: result.verificationOnly,
  };
}

export function prepareMaintenanceReportAppend(sql: SqlClient.SqlClient, event: unknown) {
  return Effect.gen(function* () {
    const report = maintenanceReportIdentity(event);
    if (!report) return { report: null, duplicate: null } as const;
    const existing = yield* sql<{
      readonly threadId: string;
      readonly payloadDigest: string;
      readonly eventJson: string | null;
    }>`
      SELECT thread_id AS "threadId", payload_digest AS "payloadDigest",
        event_json AS "eventJson"
      FROM maintenance_report_deliveries
      WHERE owner = 'local-profile' AND incident_id = ${report.incidentId}
        AND result_id = ${report.resultId}
    `;
    const receipt = existing[0];
    if (receipt) {
      if (receipt.threadId !== report.threadId || receipt.payloadDigest !== report.digest) {
        return yield* Effect.fail(new Error("Conflicting maintenance report receipt."));
      }
      if (receipt.eventJson === null) {
        return yield* Effect.fail(new Error("Maintenance report receipt is incomplete."));
      }
      return {
        report,
        duplicate: yield* decodeEventCompat(JSON.parse(receipt.eventJson)),
      } as const;
    }
    const incident = yield* sql<{
      readonly state: string;
      readonly origin: string | null;
      readonly jobState: string | null;
    }>`
      SELECT incident.state, incident.origin, job.state AS "jobState"
      FROM maintenance_incidents incident
      LEFT JOIN maintenance_repair_jobs job ON job.repair_job_id = incident.id
      WHERE incident.id = ${report.incidentId}
    `;
    const expectedState = report.verificationOnly ? "waiting" : "repairing";
    const outcomeAllowed =
      !report.verificationOnly ||
      report.outcome === "verified-resolved" ||
      report.outcome === "blocked" ||
      report.outcome === "unresolved";
    if (
      incident[0]?.state !== expectedState ||
      incident[0].jobState !== (report.verificationOnly ? "waiting" : "running") ||
      incident[0].origin !== report.threadId ||
      !outcomeAllowed
    ) {
      return yield* Effect.fail(
        new Error("Maintenance incident or report authority is no longer valid."),
      );
    }
    const origin = yield* sql<{
      readonly deletedAt: string | null;
      readonly deletingAt: string | null;
      readonly archivedAt: string | null;
    }>`
      SELECT deleted_at AS "deletedAt", deleting_at AS "deletingAt",
        archived_at AS "archivedAt"
      FROM projection_threads WHERE thread_id = ${report.threadId}
    `;
    if (
      !origin[0] ||
      origin[0].deletedAt !== null ||
      origin[0].deletingAt !== null ||
      origin[0].archivedAt !== null
    ) {
      return yield* Effect.fail(new Error("Maintenance report origin is unavailable."));
    }
    return { report, duplicate: null } as const;
  });
}

export function commitMaintenanceReportAppend(
  sql: SqlClient.SqlClient,
  report: MaintenanceReportIdentity | null,
  persisted: OrchestrationEvent,
) {
  if (!report) return Effect.void;
  const expectedState = report.verificationOnly ? "waiting" : "repairing";
  const nextState =
    report.outcome === "verified-resolved"
      ? "resolved"
      : report.outcome === "waiting-for-activation"
        ? "waiting"
        : "blocked";
  return Effect.gen(function* () {
    yield* sql`
      INSERT INTO maintenance_report_deliveries (
        incident_id, result_id, owner, thread_id, command_id, activity_id,
        payload_digest, event_id, event_sequence, event_json, committed_at
      ) VALUES (
        ${report.incidentId}, ${report.resultId}, 'local-profile', ${report.threadId},
        ${report.commandId}, ${report.activityId}, ${report.digest}, ${persisted.eventId},
        ${persisted.sequence}, ${JSON.stringify(persisted)}, ${persisted.occurredAt}
      )
    `;
    const job = yield* sql`
      UPDATE maintenance_repair_jobs SET state = ${nextState}, report_id = ${report.resultId},
        report_digest = ${report.digest}, report_event_id = ${persisted.eventId}
      WHERE repair_job_id = ${report.incidentId}
        AND EXISTS (
          SELECT 1 FROM maintenance_incidents incident
          WHERE incident.id = ${report.incidentId} AND incident.state = ${expectedState}
        ) AND state = ${report.verificationOnly ? "waiting" : "running"} RETURNING repair_job_id
    `;
    if (job.length === 0)
      return yield* Effect.fail(new Error("Repair job authority changed before report commit."));
    const incident = yield* sql`
      UPDATE maintenance_incidents SET state = ${nextState}, child = COALESCE(child, (
        SELECT child_thread_id FROM maintenance_repair_jobs WHERE repair_job_id = ${report.incidentId}
      )), detail = ${report.summary}
      WHERE id = ${report.incidentId} AND state = ${expectedState} RETURNING id
    `;
    if (incident.length === 0)
      return yield* Effect.fail(new Error("Maintenance incident changed before report commit."));
  });
}

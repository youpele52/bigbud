import { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { ModelSelection } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

import type { ClaimedRepairJob } from "./Repair.types.ts";
import type { RepairToolName } from "./Repair.validation.ts";
import type { RepairActionId } from "./Repair.types.ts";

export const requireRepairing = Effect.fn("requireRepairing")(function* (
  sql: SqlClient.SqlClient,
  repairJobId: string,
) {
  const rows = yield* sql<{ readonly incidentState: string; readonly jobState: string }>`
    SELECT incident.state AS "incidentState", job.state AS "jobState"
    FROM maintenance_repair_jobs AS job
    JOIN maintenance_incidents AS incident ON incident.id = job.incident_id
    WHERE job.repair_job_id = ${repairJobId} AND incident.expires > ${Date.now()} AND job.grant_generation=1 AND job.deadline_at > ${new Date().toISOString()}
  `;
  if (
    rows[0]?.incidentState !== "repairing" ||
    (rows[0]?.jobState !== "running" && rows[0]?.jobState !== "creating")
  ) {
    return yield* Effect.fail(new Error("Repair authority is no longer active."));
  }
});

export const loadRepairJob = Effect.fn("loadRepairJob")(function* (
  sql: SqlClient.SqlClient,
  repairJobId: string,
): Effect.fn.Return<ClaimedRepairJob | null, Error> {
  const rows = yield* sql<{
    readonly state: string;
    readonly modelSelectionJson: string | null;
    readonly executionTargetsJson: string | null;
    readonly originThreadId: string | null;
    readonly childThreadId: string;
    readonly childProjectId: string;
    readonly initialMessageId: string;
    readonly createCommandId: string;
    readonly turnId: string;
    readonly turnCommandId: string;
    readonly safeSummary: string;
    readonly evidenceDigest: string;
    readonly deadlineAt: string;
    readonly decisionCount: number;
    readonly decisionInflight: number;
  }>`
    SELECT job.state, job.model_selection_json AS "modelSelectionJson",
      job.execution_targets_json AS "executionTargetsJson",
      job.origin_thread_id AS "originThreadId", job.child_thread_id AS "childThreadId",
      job.child_project_id AS "childProjectId", job.initial_message_id AS "initialMessageId",
      job.create_command_id AS "createCommandId", job.turn_id AS "turnId",
      job.turn_command_id AS "turnCommandId", job.safe_summary AS "safeSummary",
      job.evidence_digest AS "evidenceDigest", job.deadline_at AS "deadlineAt",
      job.decision_count AS "decisionCount", job.decision_inflight AS "decisionInflight"
    FROM maintenance_repair_jobs AS job
    WHERE job.repair_job_id = ${repairJobId}
  `;
  const row = rows[0];
  if (!row) return null;
  let selection: unknown = null;
  let targets: unknown = null;
  try {
    selection = row.modelSelectionJson ? JSON.parse(row.modelSelectionJson) : null;
    targets = row.executionTargetsJson ? JSON.parse(row.executionTargetsJson) : null;
  } catch {
    return yield* Effect.fail(new Error("Repair selection binding is malformed."));
  }
  if (selection !== null && !Schema.is(ModelSelection)(selection)) {
    return yield* Effect.fail(new Error("Repair model selection is invalid."));
  }
  if (targets !== null && (typeof targets !== "object" || Array.isArray(targets))) {
    return yield* Effect.fail(new Error("Repair execution target binding is invalid."));
  }
  const allowedStates = new Set([
    "claimed",
    "creating",
    "running",
    "waiting",
    "blocked",
    "resolved",
    "unresolved",
  ]);
  if (!allowedStates.has(row.state)) return yield* Effect.fail(new Error("Unknown repair state."));
  return {
    repairJobId,
    state: row.state as ClaimedRepairJob["state"],
    modelSelection: selection as ClaimedRepairJob["modelSelection"],
    executionTargets: targets as ClaimedRepairJob["executionTargets"],
    originThreadId: row.originThreadId ? ThreadId.makeUnsafe(row.originThreadId) : null,
    childId: ThreadId.makeUnsafe(row.childThreadId),
    childProjectId: row.childProjectId,
    initialMessageId: row.initialMessageId as ClaimedRepairJob["initialMessageId"],
    createCommandId: row.createCommandId,
    turnId: row.turnId as ClaimedRepairJob["turnId"],
    turnCommandId: row.turnCommandId,
    safeSummary: row.safeSummary,
    evidenceDigest: row.evidenceDigest,
    deadlineAt: row.deadlineAt,
    decisionCount: row.decisionCount,
    decisionInflight: row.decisionInflight === 1,
  };
});

export const reserveRepairAction = Effect.fn("reserveRepairAction")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly repairJobId: string;
    readonly actionId: RepairActionId;
    readonly tool: RepairToolName;
    readonly expectedRevision: number;
    readonly createdAt: string;
  },
) {
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const quarantine = input.tool === "quarantine_owned_partial";
      const retry = input.tool === "retry_original_transaction";
      const updated = yield* sql<{ readonly actionCount: number }>`
        UPDATE maintenance_repair_jobs SET
          action_count = action_count + 1,
          mutation_count = mutation_count + ${quarantine ? 1 : 0},
          retry_count = retry_count + ${retry ? 1 : 0}
        WHERE repair_job_id = ${input.repairJobId}
          AND state = 'running' AND revision = ${input.expectedRevision}
          AND grant_generation = 1
          AND action_count < 20
          AND mutation_count + ${quarantine ? 1 : 0} <= 1
          AND retry_count + ${retry ? 1 : 0} <= 1
          AND deadline_at > ${input.createdAt}
          AND EXISTS (
            SELECT 1 FROM maintenance_incidents incident
            WHERE incident.id = maintenance_repair_jobs.incident_id
              AND incident.state = 'repairing' AND incident.expires > ${Date.now()}
          )
        RETURNING action_count AS "actionCount"
      `;
      if (!updated[0])
        return yield* Effect.fail(new Error("Repair action budget or authority is exhausted."));
      yield* sql`
        INSERT INTO maintenance_repair_actions (
          repair_job_id, action_id, action_kind, expected_revision, state, intent_at
        ) VALUES (
          ${input.repairJobId}, ${input.actionId}, ${input.tool},
          ${input.expectedRevision}, 'dispatching', ${input.createdAt}
        )
      `;
    }),
  );
});

export const settleRepairAction = Effect.fn("settleRepairAction")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly repairJobId: string;
    readonly actionId: RepairActionId;
    readonly state: "complete" | "uncertain" | "rejected";
    readonly receiptJson: string | null;
    readonly revision: number;
  },
) {
  yield* sql.withTransaction(
    Effect.gen(function* () {
      // An in-flight owner call may settle after Stop or expiry. Persist its receipt
      // for reconciliation, but never let that receipt revive its authority.
      const changed = yield* sql`
        UPDATE maintenance_repair_actions SET state = ${input.state}, receipt_json = ${input.receiptJson}
        WHERE repair_job_id = ${input.repairJobId} AND action_id = ${input.actionId}
          AND state = 'dispatching' RETURNING action_id
      `;
      if (changed.length === 0)
        return yield* Effect.fail(new Error("Repair action intent is no longer settleable."));
      yield* sql`
        UPDATE maintenance_repair_jobs SET revision = MAX(revision, ${input.revision})
        WHERE repair_job_id = ${input.repairJobId} AND state = 'running' AND grant_generation = 1
          AND EXISTS (
            SELECT 1 FROM maintenance_incidents incident
            WHERE incident.id = maintenance_repair_jobs.incident_id
              AND incident.state = 'repairing' AND incident.expires > ${Date.now()}
          )
      `;
    }),
  );
});

export const beginDecision = Effect.fn("beginRepairDecision")(function* (
  sql: SqlClient.SqlClient,
  repairJobId: string,
  now: string,
) {
  const rows = yield* sql`
    UPDATE maintenance_repair_jobs SET decision_inflight = 1
    WHERE repair_job_id = ${repairJobId} AND state = 'running' AND grant_generation = 1
      AND decision_inflight = 0 AND decision_count < 20 AND deadline_at > ${now}
      AND EXISTS (
        SELECT 1 FROM maintenance_incidents incident
        WHERE incident.id = maintenance_repair_jobs.incident_id AND incident.state = 'repairing' AND incident.expires > ${Date.now()}
      ) RETURNING repair_job_id
  `;
  if (rows.length === 0)
    return yield* Effect.fail(new Error("Repair decision cannot start under current authority."));
});

export const finishDecision = Effect.fn("finishRepairDecision")(function* (
  sql: SqlClient.SqlClient,
  repairJobId: string,
  now: string,
) {
  const rows = yield* sql`
    UPDATE maintenance_repair_jobs SET decision_inflight = 0, decision_count = decision_count + 1
    WHERE repair_job_id = ${repairJobId} AND state = 'running' AND grant_generation = 1
      AND decision_inflight = 1 AND deadline_at > ${now}
      AND EXISTS (
        SELECT 1 FROM maintenance_incidents incident
        WHERE incident.id = maintenance_repair_jobs.incident_id AND incident.state = 'repairing' AND incident.expires > ${Date.now()}
      ) RETURNING repair_job_id
  `;
  if (rows.length === 0)
    return yield* Effect.fail(new Error("Repair decision receipt lost its authority."));
});

import { isolatedRepairProvider } from "@bigbud/shared/maintenance.models";
import { createHash } from "node:crypto";
import { MessageId, ThreadId, TurnId } from "@bigbud/contracts/core/baseSchemas";
import { ModelSelection } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

import {
  isLocalRepairExecutionTargets,
  localRepairExecutionTargets,
  normalizeRepairExecutionTargets,
} from "./Repair.executionTargets.ts";

const OWNER = "local-profile";
const MAX_INCIDENT_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

const hashId = (kind: string, value: string) =>
  createHash("sha256").update(`${kind}\n${value}`).digest("hex").slice(0, 40);

const parseOrigin = (origin: string | null): ThreadId | null => {
  if (origin === null) return null;
  if (origin.length === 0 || origin.length > 256) throw new Error("Invalid repair origin.");
  return ThreadId.makeUnsafe(origin);
};

export const claimRepair = Effect.fn("claimRepair")(function* (
  sql: SqlClient.SqlClient,
  incidentId: string,
  origin: string | null,
  explicitModelSelection?: ModelSelection,
): Effect.fn.Return<void, Error> {
  if (incidentId.length === 0 || incidentId.length > 256) {
    return yield* Effect.fail(new Error("Invalid repair incident ID."));
  }
  const incidentRows = yield* sql<{
    readonly state: string;
    readonly origin: string | null;
    readonly title: string;
    readonly evidence: string | null;
    readonly expires: number;
    readonly child: string | null;
  }>`
    SELECT state, origin, title, evidence, expires, child
    FROM maintenance_incidents WHERE id = ${incidentId}
  `;
  const incident = incidentRows[0];
  if (!incident || incident.state !== "repairing") {
    return yield* Effect.fail(new Error("Repair claim requires an incident in repairing state."));
  }
  if (incident.expires <= Date.now() || Date.now() - incident.expires > MAX_INCIDENT_LIFETIME_MS) {
    return yield* Effect.fail(new Error("Repair incident evidence has expired."));
  }
  if (incident.origin !== origin) {
    return yield* Effect.fail(
      new Error("Repair origin does not match the captured incident address."),
    );
  }
  const originThreadId = parseOrigin(incident.origin);
  const existing = yield* sql<{
    readonly state: string;
    readonly grantGeneration: number;
    readonly revision: number;
    readonly modelSelectionSequence: number | null;
    readonly modelSelectionJson: string | null;
    readonly startedAt: string | null;
    readonly actionCount: number;
    readonly decisionCount: number;
    readonly decisionInflight: number;
  }>`
    SELECT state, grant_generation AS "grantGeneration", revision,
      model_selection_sequence AS "modelSelectionSequence",
      model_selection_json AS "modelSelectionJson", started_at AS "startedAt",
      action_count AS "actionCount", decision_count AS "decisionCount",
      decision_inflight AS "decisionInflight"
    FROM maintenance_repair_jobs WHERE repair_job_id = ${incidentId}
  `;

  const selectionRows = yield* sql<{
    readonly sequence: number;
    readonly modelSelectionJson: string;
    readonly executionTargetsJson: string;
  }>`
    SELECT sequence, model_selection_json AS "modelSelectionJson",
      execution_targets_json AS "executionTargetsJson"
    FROM maintenance_human_model_selections
    WHERE owner = ${OWNER}
    ORDER BY sequence DESC LIMIT 1
  `;
  const latest = selectionRows[0];
  let selection: unknown = null;
  let executionTargets: unknown = null;
  if (latest) {
    try {
      selection = JSON.parse(latest.modelSelectionJson);
      executionTargets = JSON.parse(latest.executionTargetsJson);
    } catch {
      selection = null;
      executionTargets = null;
    }
  }
  const validSelection = Schema.is(ModelSelection)(selection) ? selection : null;
  const normalizedTargets = normalizeRepairExecutionTargets(executionTargets);
  const targetIsLocal = isLocalRepairExecutionTargets(normalizedTargets);
  const recentEligibleSelection =
    validSelection?.provider === isolatedRepairProvider && targetIsLocal ? validSelection : null;
  const explicitSelectionIsSafe =
    explicitModelSelection !== undefined &&
    Schema.is(ModelSelection)(explicitModelSelection) &&
    explicitModelSelection.provider === isolatedRepairProvider;
  const safeSelection =
    explicitModelSelection === undefined
      ? recentEligibleSelection
      : explicitSelectionIsSafe
        ? explicitModelSelection
        : null;
  const safeTargets =
    explicitModelSelection === undefined
      ? targetIsLocal
        ? normalizedTargets
        : null
      : explicitSelectionIsSafe
        ? localRepairExecutionTargets()
        : null;
  const now = new Date();
  const deadlineAt = new Date(now.getTime() + 30 * 60 * 1000).toISOString();
  const childId = ThreadId.makeUnsafe(`maintenance-repair-${hashId("child", incidentId)}`);
  const childProjectId = "maintenance-repair-private-v1";
  const initialMessageId = MessageId.makeUnsafe(
    `maintenance-repair-message-${hashId("message", incidentId)}`,
  );
  const createCommandId = `server:maintenance:create:${hashId("create", incidentId)}`;
  const turnId = TurnId.makeUnsafe(`maintenance-repair-turn-${hashId("turn", incidentId)}`);
  const turnCommandId = `server:maintenance:turn:${hashId("turn-command", incidentId)}`;
  const digest = createHash("sha256")
    .update(incident.evidence ?? "unavailable")
    .digest("hex");
  const state = safeSelection ? "claimed" : "blocked";
  if (existing[0]) {
    if (
      explicitSelectionIsSafe &&
      existing[0].state === "blocked" &&
      existing[0].grantGeneration === 1 &&
      existing[0].revision === 0 &&
      existing[0].modelSelectionSequence === null &&
      existing[0].modelSelectionJson === null &&
      existing[0].startedAt === null &&
      existing[0].actionCount === 0 &&
      existing[0].decisionCount === 0 &&
      existing[0].decisionInflight === 0 &&
      incident.child === null
    ) {
      yield* sql`
        UPDATE maintenance_repair_jobs
        SET state = 'claimed', model_selection_sequence = NULL,
          model_selection_json = ${JSON.stringify(safeSelection)},
          execution_targets_json = ${JSON.stringify(safeTargets)}
        WHERE repair_job_id = ${incidentId} AND state = 'blocked'
          AND grant_generation = 1 AND revision = 0 AND model_selection_sequence IS NULL
          AND model_selection_json IS NULL
          AND started_at IS NULL AND action_count = 0 AND decision_count = 0
          AND decision_inflight = 0
          AND NOT EXISTS (
            SELECT 1 FROM maintenance_repair_actions
            WHERE repair_job_id = ${incidentId}
          )
          AND EXISTS (
            SELECT 1 FROM maintenance_incidents
            WHERE id = ${incidentId} AND state = 'repairing' AND child IS NULL
          )
      `;
    }
    return;
  }
  yield* sql`
    INSERT INTO maintenance_repair_jobs (
      repair_job_id, incident_id, owner, grant_generation, state, revision,
      model_selection_sequence, model_selection_json, execution_targets_json, origin_thread_id,
      child_thread_id, child_project_id, initial_message_id, create_command_id,
      turn_id, turn_command_id, safe_summary, evidence_digest, deadline_at
    ) VALUES (
      ${incidentId}, ${incidentId}, ${OWNER}, 1, ${state}, 0,
      ${safeSelection && explicitModelSelection === undefined ? (latest?.sequence ?? null) : null},
      ${safeSelection ? JSON.stringify(safeSelection) : null},
      ${safeSelection ? JSON.stringify(safeTargets) : null}, ${originThreadId},
      ${childId}, ${childProjectId}, ${initialMessageId}, ${createCommandId},
      ${turnId}, ${turnCommandId}, 'Maintenance repair', ${digest}, ${deadlineAt}
    ) ON CONFLICT(repair_job_id) DO NOTHING
  `;
  if (!safeSelection) {
    yield* sql`
      UPDATE maintenance_incidents SET state = 'blocked',
        detail = 'No eligible, locally available accepted human model is available for repair.'
      WHERE id = ${incidentId} AND state = 'repairing'
    `;
  }
});

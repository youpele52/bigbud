import { createHash } from "node:crypto";
import {
  LOCAL_EXECUTION_TARGET_ID,
  MessageId,
  ThreadId,
  TurnId,
} from "@bigbud/contracts/core/baseSchemas";
import { ModelSelection } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

import { resolveProviderSessionExecutionTargets } from "../../provider/providerSessionExecutionTargets.ts";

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
  }>`
    SELECT state, origin, title, evidence, expires
    FROM maintenance_incidents WHERE id = ${incidentId}
  `;
  const incident = incidentRows[0];
  if (!incident || incident.state !== "repairing") {
    return yield* Effect.fail(new Error("Repair claim requires an incident in repairing state."));
  }
  if (incident.expires <= Date.now() || Date.now() - incident.expires > MAX_INCIDENT_LIFETIME_MS) {
    return yield* Effect.fail(new Error("Repair incident evidence has expired."));
  }
  if (incident.origin !== null && origin !== null && incident.origin !== origin) {
    return yield* Effect.fail(
      new Error("Repair origin does not match the captured incident address."),
    );
  }
  const originThreadId = parseOrigin(origin ?? incident.origin);
  const existing = yield* sql<{ readonly repairJobId: string }>`
    SELECT repair_job_id AS "repairJobId" FROM maintenance_repair_jobs
    WHERE repair_job_id = ${incidentId}
  `;
  if (existing[0]) return;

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
  const validTargets =
    executionTargets && typeof executionTargets === "object" && !Array.isArray(executionTargets)
      ? (executionTargets as Record<string, unknown>)
      : null;
  const targetValuesAreValid = validTargets
    ? Object.values(validTargets).every(
        (value) => value === null || value === undefined || typeof value === "string",
      )
    : false;
  const normalizedTargets =
    targetValuesAreValid && validTargets
      ? resolveProviderSessionExecutionTargets({
          providerRuntimeExecutionTargetId: validTargets.providerRuntimeExecutionTargetId as
            | string
            | null
            | undefined,
          workspaceExecutionTargetId: validTargets.workspaceExecutionTargetId as
            | string
            | null
            | undefined,
          executionTargetId: validTargets.executionTargetId as string | null | undefined,
        })
      : null;
  const targetIsLocal =
    normalizedTargets !== null &&
    Object.values(normalizedTargets).every((value) => value === LOCAL_EXECUTION_TARGET_ID);
  const safeSelection = validSelection && targetIsLocal ? validSelection : null;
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
  yield* sql`
    INSERT INTO maintenance_repair_jobs (
      repair_job_id, incident_id, owner, grant_generation, state, revision,
      model_selection_sequence, model_selection_json, execution_targets_json, origin_thread_id,
      child_thread_id, child_project_id, initial_message_id, create_command_id,
      turn_id, turn_command_id, safe_summary, evidence_digest, deadline_at
    ) VALUES (
      ${incidentId}, ${incidentId}, ${OWNER}, 1, ${state}, 0,
      ${safeSelection ? (latest?.sequence ?? null) : null},
      ${safeSelection ? JSON.stringify(safeSelection) : null},
      ${safeSelection ? JSON.stringify(normalizedTargets) : null}, ${originThreadId},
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

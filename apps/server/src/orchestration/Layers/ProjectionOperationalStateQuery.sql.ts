import {
  DELEGATION_MODEL_CHOICE_REQUESTED_ACTIVITY_KIND,
  DELEGATION_MODEL_CHOICE_RESOLVED_ACTIVITY_KIND,
} from "@bigbud/contracts/orchestration/orchestration.delegationModelChoice";
import { Schema } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import {
  ProjectionLatestTurnDbRowSchema,
  ProjectionProjectDbRowSchema,
  ProjectionThreadActivityDbRowSchema,
  ProjectionThreadDbRowSchema,
  ProjectionThreadMessageDbRowSchema,
  ProjectionThreadSessionDbRowSchema,
  ProjectionThreadTaskDbRowSchema,
} from "./ProjectionSnapshotQuerySql.schemas.ts";
import { unresolvedModelChoiceRequestsCtes } from "../../persistence/DelegatedModelChoiceSql.ts";
import { threadOrganizationJsonSql } from "../../persistence/Layers/ProjectionThreads.organization.ts";
import { projectionProjectColumnsSql } from "./ProjectionOperationalStateQuery.projectSql.ts";

export const STARTUP_OPERATIONAL_MESSAGE_LIMIT = 50;
export const STARTUP_OPERATIONAL_ACTIVITY_LIMIT = 100;

/**
 * The startup operational predicate over a `projection_threads t` row. The startup window loads
 * exactly the threads it matches; read-model eviction re-checks it per thread so an evicted thread
 * is always one a restart would also have left out.
 */
export const operationalThreadPredicateSql = (sql: SqlClient.SqlClient) => sql`
  EXISTS (
      SELECT 1 FROM projection_thread_sessions s
      WHERE s.thread_id = t.thread_id AND (s.status IN ('starting', 'running') OR s.retained_family = 1)
    )
    OR EXISTS (
      SELECT 1 FROM projection_pending_approvals p
      WHERE p.thread_id = t.thread_id AND p.status = 'pending'
    )
    OR EXISTS (
      SELECT 1 FROM projection_pending_user_inputs u
      WHERE u.thread_id = t.thread_id AND u.status = 'pending'
    )
    OR EXISTS (
      SELECT 1 FROM projection_thread_tasks k
      WHERE k.thread_id = t.thread_id
        AND json_extract(k.task_json, '$.status') IN ('pending', 'inProgress')
    )
    OR EXISTS (
      SELECT 1 FROM projection_thread_watches w
      WHERE (w.watcher_thread_id = t.thread_id OR w.watched_thread_id = t.thread_id)
        AND w.status = 'active'
    )
    OR EXISTS (
      SELECT 1 FROM thread_delegations d
      WHERE (d.caller_thread_id = t.thread_id OR d.child_thread_id = t.thread_id)
        AND d.state NOT IN ('completed', 'compensated', 'failed')
    )
    OR t.pinned_at IS NOT NULL
    OR json_array_length(t.queued_prompts_json) > 0
    -- Startup settles an orphaned pending turn start, so the thread must be loaded.
    OR t.pending_turn_start_json IS NOT NULL
    -- Sleep and wake recovery acts on these threads after a restart.
    OR t.recovery_json IS NOT NULL
    OR EXISTS (
      SELECT 1 FROM thread_recovery_intents r
      WHERE r.thread_id = t.thread_id AND r.disposition = 'active' AND r.recovery_status != 'none'
    )
  `;

export function makeStartupOperationalWindowSql(sql: SqlClient.SqlClient) {
  const operationalThreadPredicate = operationalThreadPredicateSql(sql);

  const listOperationalThreadRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectionThreadDbRowSchema,
    execute: () => sql`
      SELECT
        t.thread_id AS "threadId", t.project_id AS "projectId", t.title, t.purpose,
        COALESCE(t.elevator_summary, t.title) AS "elevatorSummary",
        t.elevator_summary_message_count AS "elevatorSummaryMessageCount",
        t.provider_runtime_execution_target_id AS "providerRuntimeExecutionTargetId",
        t.workspace_execution_target_id AS "workspaceExecutionTargetId",
        t.execution_target_id AS "executionTargetId", t.model_selection_json AS "modelSelection",
        t.runtime_mode AS "runtimeMode", t.interaction_mode AS "interactionMode", t.branch,
        t.provider_mode_selection_json AS "providerModeSelection",
        t.pending_mode_selection_json AS "pendingSelection",
        t.access_follows_parent AS "accessFollowsParent",
        t.worktree_path AS "worktreePath",
        CASE WHEN t.parent_thread_id IS NULL OR t.parent_thread_title IS NULL THEN NULL ELSE json_object(
          'threadId', t.parent_thread_id, 'title', t.parent_thread_title,
          'projectId', COALESCE(t.parent_thread_project_id, t.project_id)
        ) END AS "parentThread",
        CASE WHEN t.fork_reason IS NULL THEN NULL ELSE json_object('forkPointMessageId', t.fork_point_message_id, 'reason', t.fork_reason, 'failureEventId', t.fork_failure_event_id) END AS "forkOrigin",
        t.latest_turn_id AS "latestTurnId", t.created_at AS "createdAt", t.updated_at AS "updatedAt",
        t.last_activity_at AS "lastActivityAt",
        t.queued_prompts_json AS "queuedPrompts",
        t.pending_interrupt_flush_intent_json AS "pendingInterruptFlushIntent",
        t.pending_turn_control_operation_json AS "pendingTurnControlOperation",
        t.queue_hold AS "queueHold",
        t.pending_turn_start_json AS "pendingTurnStart",
        t.recovery_json AS "recovery",
        ${threadOrganizationJsonSql(sql, "t")} AS "organization",
        t.archived_at AS "archivedAt", t.pinned_at AS "pinnedAt", t.deleting_at AS "deletingAt",
        t.deleted_at AS "deletedAt"
      FROM projection_threads t
      WHERE ${operationalThreadPredicate}
      ORDER BY t.created_at ASC, t.thread_id ASC
    `,
  });

  const listOperationalProjectRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectionProjectDbRowSchema,
    execute: () => sql`
      SELECT
        ${projectionProjectColumnsSql(sql)}
      FROM projection_projects p
      WHERE EXISTS (
        SELECT 1 FROM projection_threads t WHERE t.project_id = p.project_id
          AND ${operationalThreadPredicate}
      )
      ORDER BY p.created_at ASC, p.project_id ASC
    `,
  });

  const listActiveThreadMessageRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectionThreadMessageDbRowSchema,
    execute: () => sql`
      WITH ranked AS (
        SELECT
          m.message_id AS "messageId",
          m.thread_id AS "threadId",
          m.turn_id AS "turnId",
          m.role,
          m.text,
          m.attachments_json AS "attachments",
          m.reply_to_json AS "replyTo",
          m.origin_segments_json AS "originSegments",
          m.is_streaming AS "isStreaming",
          m.created_at AS "createdAt",
          m.updated_at AS "updatedAt",
          ROW_NUMBER() OVER (
            PARTITION BY m.thread_id
            ORDER BY m.created_at DESC, m.message_id DESC
          ) AS row_number
        FROM projection_thread_messages m
        LEFT JOIN projection_thread_sessions s ON s.thread_id = m.thread_id
        WHERE s.status IN ('starting', 'running')
          OR EXISTS (
            SELECT 1 FROM projection_pending_approvals p
            WHERE p.thread_id = m.thread_id AND p.status = 'pending'
          )
          OR EXISTS (
            SELECT 1 FROM projection_pending_user_inputs u
            WHERE u.thread_id = m.thread_id AND u.status = 'pending'
          )
      )
      SELECT
        "messageId", "threadId", "turnId", role, text, attachments, "replyTo", "originSegments",
        "isStreaming", "createdAt", "updatedAt"
      FROM ranked
      WHERE row_number <= ${STARTUP_OPERATIONAL_MESSAGE_LIMIT}
      ORDER BY "threadId" ASC, "createdAt" ASC, "messageId" ASC
    `,
  });

  const listActiveThreadActivityRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectionThreadActivityDbRowSchema,
    execute: () => startupActivityWindowStatement(sql),
  });

  const listOperationalSessionRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectionThreadSessionDbRowSchema,
    execute: () => sql`
      SELECT
        s.thread_id AS "threadId",
        s.status,
        s.provider_name AS "providerName",
        s.provider_session_id AS "providerSessionId",
        s.provider_thread_id AS "providerThreadId",
        s.runtime_mode AS "runtimeMode",
        s.active_turn_id AS "activeTurnId",
        s.session_epoch AS "sessionEpoch",
        s.retained_family AS "retainedFamily",
        s.reason,
        s.last_error AS "lastError",
        s.updated_at AS "updatedAt"
      FROM projection_thread_sessions s
      WHERE EXISTS (
        SELECT 1 FROM projection_threads t
        WHERE t.thread_id = s.thread_id
          AND ${operationalThreadPredicate}
      )
      ORDER BY s.thread_id ASC
    `,
  });

  const listOperationalLatestTurnRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectionLatestTurnDbRowSchema,
    execute: () => sql`
      WITH ranked AS (
        SELECT
          turns.thread_id AS "threadId",
          turns.turn_id AS "turnId",
          turns.terminal_outcome AS "terminalOutcome",
          turns.state,
          turns.requested_at AS "requestedAt",
          turns.started_at AS "startedAt",
          turns.completed_at AS "completedAt",
          turns.assistant_message_id AS "assistantMessageId",
          turns.source_proposed_plan_thread_id AS "sourceProposedPlanThreadId",
          turns.source_proposed_plan_id AS "sourceProposedPlanId",
          ROW_NUMBER() OVER (
            PARTITION BY turns.thread_id
            ORDER BY turns.requested_at DESC, turns.turn_id DESC
          ) AS row_number
        FROM projection_turns turns
        WHERE turns.turn_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM projection_threads t
            WHERE t.thread_id = turns.thread_id
              AND ${operationalThreadPredicate}
          )
      )
      SELECT
        "threadId", "turnId", "terminalOutcome", state, "requestedAt", "startedAt", "completedAt",
        "assistantMessageId", "sourceProposedPlanThreadId", "sourceProposedPlanId"
      FROM ranked
      WHERE row_number = 1
      ORDER BY "threadId" ASC
    `,
  });

  const listActiveThreadTaskRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ProjectionThreadTaskDbRowSchema,
    execute: () => sql`
      SELECT
        task_id AS "taskId", thread_id AS "threadId", task_json AS task,
        created_at AS "createdAt", updated_at AS "updatedAt"
      FROM projection_thread_tasks
      WHERE json_extract(task_json, '$.status') IN ('pending', 'inProgress')
      ORDER BY thread_id ASC, created_at ASC, task_id ASC
    `,
  });

  return {
    listOperationalProjectRows,
    listOperationalThreadRows,
    listActiveThreadMessageRows,
    listActiveThreadActivityRows,
    listActiveThreadTaskRows,
    listOperationalSessionRows,
    listOperationalLatestTurnRows,
  };
}

/** The startup activity window; exported so its query plan can be asserted. */
export function startupActivityWindowStatement(sql: SqlClient.SqlClient) {
  return sql`
    WITH ${unresolvedModelChoiceRequestsCtes(sql)},
    ranked AS (
      SELECT
        a.activity_id AS "activityId",
        a.thread_id AS "threadId",
        a.turn_id AS "turnId",
        a.tone,
        a.kind,
        a.summary,
        a.payload_json AS "payload",
        a.sequence,
        a.created_at AS "createdAt",
        ROW_NUMBER() OVER (
          PARTITION BY a.thread_id
          ORDER BY
            CASE WHEN a.sequence IS NULL THEN 0 ELSE 1 END DESC,
            a.sequence DESC,
            a.created_at DESC,
            a.activity_id DESC
        ) AS row_number
      FROM projection_thread_activities a
      LEFT JOIN projection_thread_sessions s ON s.thread_id = a.thread_id
      WHERE s.status IN ('starting', 'running')
        OR EXISTS (
          SELECT 1 FROM projection_pending_approvals p
          WHERE p.thread_id = a.thread_id AND p.status = 'pending'
        )
        OR EXISTS (
          SELECT 1 FROM projection_pending_user_inputs u
          WHERE u.thread_id = a.thread_id AND u.status = 'pending'
        )
        -- A held delegated first turn must stay blocked after a restart (dispatch safety).
        -- The held set is computed once, not per activity row (see DelegatedModelChoiceSql).
        OR a.thread_id IN (SELECT thread_id FROM model_choice_unresolved)
    )
    SELECT
      "activityId", "threadId", "turnId", tone, kind, summary, payload,
      sequence, "createdAt"
    FROM ranked
    WHERE row_number <= ${STARTUP_OPERATIONAL_ACTIVITY_LIMIT}
      OR (
        kind = 'approval.requested'
        AND EXISTS (
          SELECT 1 FROM projection_pending_approvals p
          WHERE p.thread_id = ranked."threadId"
            AND p.request_id = json_extract(ranked.payload, '$.requestId')
            AND p.status = 'pending'
        )
      )
      OR kind = ${DELEGATION_MODEL_CHOICE_REQUESTED_ACTIVITY_KIND}
      OR kind = ${DELEGATION_MODEL_CHOICE_RESOLVED_ACTIVITY_KIND}
      OR (
        kind = 'user-input.requested'
        AND EXISTS (
          SELECT 1 FROM projection_pending_user_inputs u
          WHERE u.thread_id = ranked."threadId"
            AND u.request_id = json_extract(ranked.payload, '$.requestId')
            AND u.status = 'pending'
        )
      )
    ORDER BY
      "threadId" ASC,
      CASE WHEN sequence IS NULL THEN 0 ELSE 1 END ASC,
      sequence ASC,
      "createdAt" ASC,
      "activityId" ASC
  `;
}

import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";
import { ThreadId } from "@bigbud/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { toPersistenceSqlError } from "../Errors.ts";
import {
  resolveProjectionWorktreeIdentity,
  WorktreeIdentityReader,
} from "./ProjectionThreads.identity.ts";
import { makeProjectDeletionSql } from "../../deletion/Layers/ProjectDeletion.sql.ts";
import { makeListRecentModelSelections } from "./ProjectionThreads.modelChoice.ts";
import { makeSetThreadRecovery } from "./ProjectionThreads.recovery.ts";
import {
  makeListPendingThreadSnoozes,
  makeSetThreadOrganization,
} from "./ProjectionThreads.organization.ts";
import { makeListIdleThreadCandidates } from "./ProjectionThreads.idle.ts";
import {
  normalizeProjectionThreadRow,
  ProjectionThreadDbRow,
  ProjectionThreadWriteRow,
} from "./ProjectionThreads.rows.ts";
import {
  DeleteProjectionThreadInput,
  GetProjectionThreadInput,
  ListProjectionThreadsByProjectInput,
  ProjectionThreadRepository,
  TouchProjectionThreadActivityInput,
  type ProjectionThreadRepositoryShape,
} from "../Services/ProjectionThreads.ts";

const makeProjectionThreadRepository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projectDeletionSql = makeProjectDeletionSql(sql);
  const readWorktreeIdentity = yield* WorktreeIdentityReader;

  const upsertProjectionThreadRow = SqlSchema.void({
    Request: ProjectionThreadWriteRow,
    execute: (row) =>
      sql`
        INSERT INTO projection_threads (
          thread_id,
          project_id,
          title,
          purpose,
          elevator_summary,
          elevator_summary_message_count,
          provider_runtime_execution_target_id,
          workspace_execution_target_id,
          execution_target_id,
          model_selection_json,
          runtime_mode,
           interaction_mode,
           provider_mode_selection_json,
           pending_mode_selection_json,
           access_follows_parent,
           branch,
           worktree_path,
           worktree_canonical_path,
           worktree_device,
           worktree_inode,
           parent_thread_id,
           parent_thread_title,
           parent_thread_project_id,
           fork_point_message_id,
           fork_reason,
           fork_failure_event_id,
          latest_turn_id,
           queued_prompts_json,
           pending_interrupt_flush_intent_json,
           pending_turn_control_operation_json,
           queue_hold,
           pending_turn_start_json,
          created_at,
          updated_at,
          last_activity_at,
          archived_at,
          pinned_at,
          deleting_at,
          deleted_at
        )
        VALUES (
          ${row.threadId},
          ${row.projectId},
          ${row.title},
          ${row.purpose},
          ${row.elevatorSummary},
          ${row.elevatorSummaryMessageCount},
          ${row.providerRuntimeExecutionTargetId},
          ${row.workspaceExecutionTargetId},
          ${row.executionTargetId},
          ${JSON.stringify(row.modelSelection)},
          ${row.runtimeMode},
           ${row.interactionMode},
           ${row.providerModeSelection == null ? null : JSON.stringify(row.providerModeSelection)},
           ${row.pendingSelection == null ? null : JSON.stringify(row.pendingSelection)},
           ${row.accessFollowsParent === false ? 0 : 1},
           ${row.branch},
           ${row.worktreePath},
           ${row.worktreeIdentity?.canonicalPath ?? null},
           ${row.worktreeIdentity?.device ?? null},
           ${row.worktreeIdentity?.inode ?? null},
           ${row.parentThread?.threadId ?? null},
           ${row.parentThread?.title ?? null},
           ${row.parentThread?.projectId ?? row.projectId},
           ${row.forkOrigin?.forkPointMessageId ?? null},
           ${row.forkOrigin?.reason ?? null},
           ${row.forkOrigin?.failureEventId ?? null},
          ${row.latestTurnId},
           ${JSON.stringify(row.queuedPrompts)},
           ${row.pendingInterruptFlushIntent == null ? null : JSON.stringify(row.pendingInterruptFlushIntent)},
           ${row.pendingTurnControlOperation == null ? null : JSON.stringify(row.pendingTurnControlOperation)},
           ${row.queueHold ? 1 : 0},
           ${row.pendingTurnStart == null ? null : JSON.stringify(row.pendingTurnStart)},
          ${row.createdAt},
          ${row.updatedAt},
          ${row.lastActivityAt},
          ${row.archivedAt},
          ${row.pinnedAt},
          ${row.deletingAt},
          ${row.deletedAt}
        )
        ON CONFLICT (thread_id)
        DO UPDATE SET
          project_id = excluded.project_id,
          title = excluded.title,
          purpose = excluded.purpose,
          elevator_summary = excluded.elevator_summary,
          elevator_summary_message_count = excluded.elevator_summary_message_count,
          provider_runtime_execution_target_id = excluded.provider_runtime_execution_target_id,
          workspace_execution_target_id = excluded.workspace_execution_target_id,
          execution_target_id = excluded.execution_target_id,
          model_selection_json = excluded.model_selection_json,
          runtime_mode = excluded.runtime_mode,
          interaction_mode = excluded.interaction_mode,
          provider_mode_selection_json = excluded.provider_mode_selection_json,
          pending_mode_selection_json = excluded.pending_mode_selection_json,
          access_follows_parent = COALESCE(
            ${row.accessFollowsParent === undefined ? null : row.accessFollowsParent ? 1 : 0},
            projection_threads.access_follows_parent
          ),
           branch = excluded.branch,
           worktree_path = excluded.worktree_path,
           worktree_canonical_path = excluded.worktree_canonical_path,
           worktree_device = excluded.worktree_device,
           worktree_inode = excluded.worktree_inode,
           parent_thread_id = excluded.parent_thread_id,
           parent_thread_title = excluded.parent_thread_title,
           parent_thread_project_id = excluded.parent_thread_project_id,
           fork_point_message_id = COALESCE(excluded.fork_point_message_id, fork_point_message_id),
           fork_reason = COALESCE(excluded.fork_reason, fork_reason),
           fork_failure_event_id = COALESCE(excluded.fork_failure_event_id, fork_failure_event_id),
          latest_turn_id = excluded.latest_turn_id,
           queued_prompts_json = excluded.queued_prompts_json,
           pending_interrupt_flush_intent_json = excluded.pending_interrupt_flush_intent_json,
           pending_turn_control_operation_json = excluded.pending_turn_control_operation_json,
           queue_hold = excluded.queue_hold,
           pending_turn_start_json = excluded.pending_turn_start_json,
          created_at = excluded.created_at,
          updated_at = excluded.updated_at,
          last_activity_at = MAX(projection_threads.last_activity_at, excluded.last_activity_at),
          archived_at = excluded.archived_at,
          pinned_at = excluded.pinned_at,
          deleting_at = excluded.deleting_at,
          deleted_at = excluded.deleted_at
      `,
  });

  const getProjectionThreadRow = SqlSchema.findOneOption({
    Request: GetProjectionThreadInput,
    Result: ProjectionThreadDbRow,
    execute: ({ threadId }) =>
      sql`
        SELECT
          thread_id AS "threadId",
          project_id AS "projectId",
          title,
          purpose,
          COALESCE(elevator_summary, title) AS "elevatorSummary",
          elevator_summary_message_count AS "elevatorSummaryMessageCount",
          provider_runtime_execution_target_id AS "providerRuntimeExecutionTargetId",
          workspace_execution_target_id AS "workspaceExecutionTargetId",
          execution_target_id AS "executionTargetId",
          model_selection_json AS "modelSelection",
          runtime_mode AS "runtimeMode",
          interaction_mode AS "interactionMode",
          provider_mode_selection_json AS "providerModeSelection",
          pending_mode_selection_json AS "pendingSelection",
          access_follows_parent AS "accessFollowsParent",
          branch,
          worktree_path AS "worktreePath",
          CASE
             WHEN parent_thread_id IS NULL OR parent_thread_title IS NULL THEN NULL
             ELSE json_object(
               'threadId', parent_thread_id,
               'title', parent_thread_title,
               'projectId', COALESCE(parent_thread_project_id, project_id)
             )
          END AS "parentThread",
          latest_turn_id AS "latestTurnId",
           queued_prompts_json AS "queuedPrompts",
           pending_interrupt_flush_intent_json AS "pendingInterruptFlushIntent",
           pending_turn_control_operation_json AS "pendingTurnControlOperation",
           queue_hold AS "queueHold",
           pending_turn_start_json AS "pendingTurnStart",
          created_at AS "createdAt",
          updated_at AS "updatedAt",
          last_activity_at AS "lastActivityAt",
          archived_at AS "archivedAt",
          pinned_at AS "pinnedAt",
          deleting_at AS "deletingAt",
          deleted_at AS "deletedAt"
        FROM projection_threads
        WHERE thread_id = ${threadId}
      `,
  });

  const listProjectionThreadRows = SqlSchema.findAll({
    Request: ListProjectionThreadsByProjectInput,
    Result: ProjectionThreadDbRow,
    execute: ({ projectId }) =>
      sql`
        SELECT
          thread_id AS "threadId",
          project_id AS "projectId",
          title,
          purpose,
          COALESCE(elevator_summary, title) AS "elevatorSummary",
          elevator_summary_message_count AS "elevatorSummaryMessageCount",
          provider_runtime_execution_target_id AS "providerRuntimeExecutionTargetId",
          workspace_execution_target_id AS "workspaceExecutionTargetId",
          execution_target_id AS "executionTargetId",
          model_selection_json AS "modelSelection",
          runtime_mode AS "runtimeMode",
          interaction_mode AS "interactionMode",
          provider_mode_selection_json AS "providerModeSelection",
          pending_mode_selection_json AS "pendingSelection",
          access_follows_parent AS "accessFollowsParent",
          branch,
          worktree_path AS "worktreePath",
          CASE
             WHEN parent_thread_id IS NULL OR parent_thread_title IS NULL THEN NULL
             ELSE json_object(
               'threadId', parent_thread_id,
               'title', parent_thread_title,
               'projectId', COALESCE(parent_thread_project_id, project_id)
             )
          END AS "parentThread",
          latest_turn_id AS "latestTurnId",
           queued_prompts_json AS "queuedPrompts",
           pending_interrupt_flush_intent_json AS "pendingInterruptFlushIntent",
           pending_turn_control_operation_json AS "pendingTurnControlOperation",
           queue_hold AS "queueHold",
           pending_turn_start_json AS "pendingTurnStart",
           created_at AS "createdAt",
          updated_at AS "updatedAt",
          last_activity_at AS "lastActivityAt",
          archived_at AS "archivedAt",
          pinned_at AS "pinnedAt",
          deleting_at AS "deletingAt",
          deleted_at AS "deletedAt"
        FROM projection_threads
        WHERE project_id = ${projectId}
        ORDER BY created_at ASC, thread_id ASC
      `,
  });

  const deleteProjectionThreadRow = SqlSchema.void({
    Request: DeleteProjectionThreadInput,
    execute: ({ threadId, threadIds, origin }) =>
      sql.withTransaction(
        Effect.gen(function* () {
          if (origin === "project-cascade") {
            yield* projectDeletionSql.assertThreadDeletionSafeForThreads({
              threadIds: (threadIds ?? [threadId]).map((id) => ThreadId.make(id)),
            });
          }
          yield* sql`
            UPDATE projection_threads
            SET parent_thread_id = NULL,
              parent_thread_title = NULL,
              parent_thread_project_id = NULL
            WHERE parent_thread_id IN (
              SELECT value FROM json_each(${JSON.stringify(threadIds ?? [threadId])})
            )
          `;
          yield* sql`
            DELETE FROM projection_threads
            WHERE thread_id IN (
              SELECT value FROM json_each(${JSON.stringify(threadIds ?? [threadId])})
            )
          `;
        }),
      ),
  });

  const touchProjectionThreadActivity = SqlSchema.void({
    Request: TouchProjectionThreadActivityInput,
    execute: ({ threadId, occurredAt }) => sql`
      UPDATE projection_threads
      SET last_activity_at = MAX(last_activity_at, ${occurredAt})
      WHERE thread_id = ${threadId}
        AND deleted_at IS NULL
    `,
  });

  const upsert: ProjectionThreadRepositoryShape["upsert"] = (row) =>
    Effect.gen(function* () {
      const worktreeIdentity = yield* resolveProjectionWorktreeIdentity(
        sql,
        row.threadId,
        row.worktreePath,
        readWorktreeIdentity,
      );
      yield* upsertProjectionThreadRow({ ...row, worktreeIdentity });
    }).pipe(Effect.mapError(toPersistenceSqlError("ProjectionThreadRepository.upsert:query")));

  const getById: ProjectionThreadRepositoryShape["getById"] = (input) =>
    getProjectionThreadRow(input).pipe(
      Effect.map(Option.map(normalizeProjectionThreadRow)),
      Effect.mapError(toPersistenceSqlError("ProjectionThreadRepository.getById:query")),
    );

  const listByProjectId: ProjectionThreadRepositoryShape["listByProjectId"] = (input) =>
    listProjectionThreadRows(input).pipe(
      Effect.map((rows) => rows.map(normalizeProjectionThreadRow)),
      Effect.mapError(toPersistenceSqlError("ProjectionThreadRepository.listByProjectId:query")),
    );

  const deleteById: ProjectionThreadRepositoryShape["deleteById"] = (input) =>
    deleteProjectionThreadRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("ProjectionThreadRepository.deleteById:query")),
    );

  const touchActivity: ProjectionThreadRepositoryShape["touchActivity"] = (input) =>
    touchProjectionThreadActivity(input).pipe(
      Effect.mapError(toPersistenceSqlError("ProjectionThreadRepository.touchActivity:query")),
    );

  return {
    upsert,
    getById,
    listByProjectId,
    deleteById,
    touchActivity,
    listRecentModelSelections: makeListRecentModelSelections(sql),
    setRecovery: makeSetThreadRecovery(sql),
    setOrganization: makeSetThreadOrganization(sql),
    listPendingSnoozes: makeListPendingThreadSnoozes(sql),
    listIdleCandidates: makeListIdleThreadCandidates(sql),
  } satisfies ProjectionThreadRepositoryShape;
});

export const ProjectionThreadRepositoryLive = Layer.effect(
  ProjectionThreadRepository,
  makeProjectionThreadRepository,
);

import { AutomationSchedule, BUILT_IN_CHATS_PROJECT_ID } from "@bigbud/contracts";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";
import { Effect, Layer, Schema } from "effect";

import { mapAutomationSchedulePersistenceError } from "./AutomationScheduleRepository.errors.ts";
import { makeAutomationScheduleLifecycleQueries } from "./AutomationScheduleRepository.lifecycle.ts";
import { makeAutomationRunQueries } from "./AutomationScheduleRepository.runs.ts";
import {
  AutomationScheduleRepository,
  type AutomationScheduleRepositoryShape,
  ClaimDueAutomationSchedulesInput,
  CreateAutomationScheduleInput,
  GetAutomationScheduleInput,
  ListAutomationSchedulesByProjectInput,
  UpdateAutomationScheduleInput,
} from "../Services/AutomationScheduleRepository.ts";

const timestampNow = () => new Date().toISOString();

const makeAutomationScheduleRepository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const runQueries = yield* makeAutomationRunQueries;
  const lifecycleQueries = yield* makeAutomationScheduleLifecycleQueries;

  const createSchedule = SqlSchema.findOne({
    Request: CreateAutomationScheduleInput,
    Result: AutomationSchedule,
    execute: (input) => {
      const createdAt = timestampNow();
      return sql`
        INSERT INTO automation_schedules (
          automation_id,
          project_id,
          target_thread_id,
          owns_target_thread,
          title,
          prompt,
          schedule_kind,
          schedule_label,
          cron_expression,
          timezone,
          run_at,
          next_run_at,
          paused_at,
          completed_at,
          deleted_at,
          lease_until,
          created_at,
          updated_at
        )
        VALUES (
          ${input.automationId},
          ${input.projectId},
          ${input.targetThreadId},
          ${input.ownsTargetThread ? 1 : 0},
          ${input.title},
          ${input.prompt},
          ${input.scheduleKind},
          ${input.scheduleLabel},
          ${input.cronExpression},
          ${input.timezone},
          ${input.runAt},
          ${input.nextRunAt},
          NULL,
          NULL,
          NULL,
          NULL,
          ${createdAt},
          ${createdAt}
        )
        RETURNING
          automation_id AS "automationId",
          project_id AS "projectId",
          target_thread_id AS "targetThreadId",
          title,
          prompt,
          schedule_kind AS "scheduleKind",
          schedule_label AS "scheduleLabel",
          cron_expression AS "cronExpression",
          timezone,
          run_at AS "runAt",
          next_run_at AS "nextRunAt",
          paused_at AS "pausedAt",
          completed_at AS "completedAt",
          deleted_at AS "deletedAt",
          created_at AS "createdAt",
          updated_at AS "updatedAt"
      `;
    },
  });

  const getScheduleById = SqlSchema.findOneOption({
    Request: GetAutomationScheduleInput,
    Result: AutomationSchedule,
    execute: ({ automationId }) =>
      sql`
        SELECT
          automation_id AS "automationId",
          project_id AS "projectId",
          target_thread_id AS "targetThreadId",
          title,
          prompt,
          schedule_kind AS "scheduleKind",
          schedule_label AS "scheduleLabel",
          cron_expression AS "cronExpression",
          timezone,
          run_at AS "runAt",
          next_run_at AS "nextRunAt",
          paused_at AS "pausedAt",
          completed_at AS "completedAt",
          deleted_at AS "deletedAt",
          created_at AS "createdAt",
          updated_at AS "updatedAt"
        FROM automation_schedules
        WHERE automation_id = ${automationId}
      `,
  });

  const listSchedulesByProject = SqlSchema.findAll({
    Request: ListAutomationSchedulesByProjectInput,
    Result: AutomationSchedule,
    execute: ({ projectId }) =>
      sql`
        SELECT
          automation_id AS "automationId",
          project_id AS "projectId",
          target_thread_id AS "targetThreadId",
          title,
          prompt,
          schedule_kind AS "scheduleKind",
          schedule_label AS "scheduleLabel",
          cron_expression AS "cronExpression",
          timezone,
          run_at AS "runAt",
          next_run_at AS "nextRunAt",
          paused_at AS "pausedAt",
          completed_at AS "completedAt",
          deleted_at AS "deletedAt",
          created_at AS "createdAt",
          updated_at AS "updatedAt"
        FROM automation_schedules
        WHERE project_id = ${projectId}
          AND deleted_at IS NULL
        ORDER BY created_at ASC, automation_id ASC
      `,
  });

  const listAllSchedules = SqlSchema.findAll({
    Request: Schema.Struct({}),
    Result: AutomationSchedule,
    execute: () =>
      sql`
        SELECT
          automation_id AS "automationId",
          COALESCE(
            automation_schedules.project_id,
            (
              SELECT projection_threads.project_id
              FROM projection_threads
              WHERE projection_threads.thread_id = automation_schedules.target_thread_id
              LIMIT 1
            ),
            ${BUILT_IN_CHATS_PROJECT_ID}
          ) AS "projectId",
          target_thread_id AS "targetThreadId",
          title,
          prompt,
          schedule_kind AS "scheduleKind",
          schedule_label AS "scheduleLabel",
          cron_expression AS "cronExpression",
          timezone,
          run_at AS "runAt",
          next_run_at AS "nextRunAt",
          paused_at AS "pausedAt",
          completed_at AS "completedAt",
          deleted_at AS "deletedAt",
          created_at AS "createdAt",
          updated_at AS "updatedAt"
        FROM automation_schedules
        WHERE deleted_at IS NULL
        ORDER BY created_at ASC, automation_id ASC
      `,
  });

  const claimDueSchedules = SqlSchema.findAll({
    Request: ClaimDueAutomationSchedulesInput,
    Result: AutomationSchedule,
    execute: ({ now, leaseUntil, limit }) =>
      sql`
        UPDATE automation_schedules
        SET lease_until = ${leaseUntil}
        WHERE automation_id IN (
          SELECT automation_id
          FROM automation_schedules
          WHERE next_run_at IS NOT NULL
            AND next_run_at <= ${now}
            AND paused_at IS NULL
            AND completed_at IS NULL
            AND deleted_at IS NULL
            AND (lease_until IS NULL OR lease_until < ${now})
          ORDER BY next_run_at ASC, automation_id ASC
          LIMIT ${limit}
        )
        RETURNING
          automation_id AS "automationId",
          project_id AS "projectId",
          target_thread_id AS "targetThreadId",
          title,
          prompt,
          schedule_kind AS "scheduleKind",
          schedule_label AS "scheduleLabel",
          cron_expression AS "cronExpression",
          timezone,
          run_at AS "runAt",
          next_run_at AS "nextRunAt",
          paused_at AS "pausedAt",
          completed_at AS "completedAt",
          deleted_at AS "deletedAt",
          created_at AS "createdAt",
          updated_at AS "updatedAt"
      `,
  });

  const updateSchedule = SqlSchema.findOne({
    Request: UpdateAutomationScheduleInput,
    Result: AutomationSchedule,
    execute: (input) =>
      sql`
        UPDATE automation_schedules
        SET
          title = COALESCE(${input.title ?? null}, title),
          prompt = COALESCE(${input.prompt ?? null}, prompt),
          schedule_kind = COALESCE(${input.scheduleKind ?? null}, schedule_kind),
          schedule_label = COALESCE(${input.scheduleLabel ?? null}, schedule_label),
          cron_expression = COALESCE(${input.cronExpression ?? null}, cron_expression),
          timezone = COALESCE(${input.timezone ?? null}, timezone),
          run_at = CASE WHEN ${input.runAt === undefined ? 0 : 1} = 1 THEN ${input.runAt ?? null} ELSE run_at END,
          next_run_at = COALESCE(${input.nextRunAt ?? null}, next_run_at),
          completed_at = CASE WHEN ${input.nextRunAt === undefined ? 1 : 0} = 1 THEN completed_at ELSE NULL END,
          updated_at = ${input.updatedAt}
        WHERE automation_id = ${input.automationId}
          AND deleted_at IS NULL
        RETURNING
          automation_id AS "automationId",
          project_id AS "projectId",
          target_thread_id AS "targetThreadId",
          title,
          prompt,
          schedule_kind AS "scheduleKind",
          schedule_label AS "scheduleLabel",
          cron_expression AS "cronExpression",
          timezone,
          run_at AS "runAt",
          next_run_at AS "nextRunAt",
          paused_at AS "pausedAt",
          completed_at AS "completedAt",
          deleted_at AS "deletedAt",
          created_at AS "createdAt",
          updated_at AS "updatedAt"
      `,
  });

  const create: AutomationScheduleRepositoryShape["create"] = (input) =>
    mapAutomationSchedulePersistenceError("create")(createSchedule(input));

  const getById: AutomationScheduleRepositoryShape["getById"] = (input) =>
    mapAutomationSchedulePersistenceError("getById")(getScheduleById(input));

  const listByProject: AutomationScheduleRepositoryShape["listByProject"] = (input) =>
    mapAutomationSchedulePersistenceError("listByProject")(listSchedulesByProject(input));

  const listAll: AutomationScheduleRepositoryShape["listAll"] = () =>
    mapAutomationSchedulePersistenceError("listAll")(listAllSchedules({}));

  const claimDue: AutomationScheduleRepositoryShape["claimDue"] = (input) =>
    mapAutomationSchedulePersistenceError("claimDue")(claimDueSchedules(input));

  const update: AutomationScheduleRepositoryShape["update"] = (input) =>
    mapAutomationSchedulePersistenceError("update")(updateSchedule(input));

  return {
    create,
    getById,
    listByProject,
    listAll,
    claimDue,
    update,
    ...lifecycleQueries,
    ...runQueries,
  } satisfies AutomationScheduleRepositoryShape;
});

export const AutomationScheduleRepositoryLive = Layer.effect(
  AutomationScheduleRepository,
  makeAutomationScheduleRepository,
);

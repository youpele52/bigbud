import { AutomationId } from "@bigbud/contracts";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";
import { Effect, Option } from "effect";

import { AutomationScheduleNotFoundError } from "../Errors.ts";
import {
  mapAutomationSchedulePersistenceError,
  mapAutomationSchedulePersistenceErrorAllowNotFound,
} from "./AutomationScheduleRepository.errors.ts";
import {
  type AutomationScheduleRepositoryShape,
  CompleteAutomationScheduleInput,
  DeleteAutomationScheduleInput,
  PauseAutomationScheduleInput,
  ResumeAutomationScheduleInput,
  UpdateAutomationScheduleNextRunInput,
} from "../Services/AutomationScheduleRepository.ts";

export const makeAutomationScheduleLifecycleQueries = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const updateScheduleNextRun = SqlSchema.void({
    Request: UpdateAutomationScheduleNextRunInput,
    execute: ({ automationId, nextRunAt, updatedAt }) =>
      sql`
        UPDATE automation_schedules
        SET next_run_at = ${nextRunAt}, completed_at = NULL, lease_until = NULL, updated_at = ${updatedAt}
        WHERE automation_id = ${automationId}
          AND deleted_at IS NULL
      `,
  });

  const pauseSchedule = Effect.fn("AutomationScheduleRepository.pauseSchedule")(function* (
    input: typeof PauseAutomationScheduleInput.Type,
  ) {
    const rows = yield* sql<{ readonly automationId: string }>`
        UPDATE automation_schedules
        SET paused_at = ${input.pausedAt}, lease_until = NULL, updated_at = ${input.updatedAt}
        WHERE automation_id = ${input.automationId}
          AND deleted_at IS NULL
          AND paused_at IS NULL
          AND completed_at IS NULL
        RETURNING automation_id AS "automationId"
      `;
    if (rows.length === 0) {
      return yield* new AutomationScheduleNotFoundError({ automationId: input.automationId });
    }
  });

  const resumeSchedule = Effect.fn("AutomationScheduleRepository.resumeSchedule")(function* (
    input: typeof ResumeAutomationScheduleInput.Type,
  ) {
    const rows = yield* sql<{ readonly automationId: string }>`
        UPDATE automation_schedules
        SET paused_at = NULL, completed_at = NULL, next_run_at = ${input.nextRunAt}, lease_until = NULL, updated_at = ${input.updatedAt}
        WHERE automation_id = ${input.automationId}
          AND deleted_at IS NULL
          AND paused_at IS NOT NULL
          AND completed_at IS NULL
        RETURNING automation_id AS "automationId"
      `;
    if (rows.length === 0) {
      return yield* new AutomationScheduleNotFoundError({ automationId: input.automationId });
    }
  });

  const completeSchedule = SqlSchema.void({
    Request: CompleteAutomationScheduleInput,
    execute: ({ automationId, completedAt, updatedAt }) =>
      sql`
        UPDATE automation_schedules
        SET completed_at = ${completedAt}, next_run_at = NULL, lease_until = NULL, updated_at = ${updatedAt}
        WHERE automation_id = ${automationId}
          AND deleted_at IS NULL
      `,
  });

  const deleteSchedule = Effect.fn("AutomationScheduleRepository.deleteSchedule")(function* (
    input: typeof DeleteAutomationScheduleInput.Type,
  ) {
    const rows = yield* sql<{ readonly ownsTargetThread: number }>`
        UPDATE automation_schedules
        SET deleted_at = ${input.deletedAt}, lease_until = NULL, updated_at = ${input.updatedAt}
        WHERE automation_id = ${input.automationId}
          AND deleted_at IS NULL
        RETURNING owns_target_thread AS "ownsTargetThread"
      `;
    const deleted = rows[0];
    if (!deleted) {
      return yield* new AutomationScheduleNotFoundError({ automationId: input.automationId });
    }
    return deleted.ownsTargetThread === 1;
  });

  const getOwningAutomationId: AutomationScheduleRepositoryShape["getOwningAutomationId"] = (
    threadId,
  ) =>
    mapAutomationSchedulePersistenceError("getOwningAutomationId")(
      sql<{ readonly automationId: string }>`
        SELECT automation_id AS "automationId" FROM automation_schedules
        WHERE target_thread_id = ${threadId} AND owns_target_thread = 1 AND deleted_at IS NULL
        ORDER BY created_at ASC, automation_id ASC LIMIT 1
      `.pipe(
        Effect.map((rows) =>
          rows[0] ? Option.some(AutomationId.make(rows[0].automationId)) : Option.none(),
        ),
      ),
    );

  const updateNextRun: AutomationScheduleRepositoryShape["updateNextRun"] = (input) =>
    mapAutomationSchedulePersistenceError("updateNextRun")(updateScheduleNextRun(input));

  const pause: AutomationScheduleRepositoryShape["pause"] = (input) =>
    mapAutomationSchedulePersistenceErrorAllowNotFound("pause")(pauseSchedule(input));

  const resume: AutomationScheduleRepositoryShape["resume"] = (input) =>
    mapAutomationSchedulePersistenceErrorAllowNotFound("resume")(resumeSchedule(input));

  const complete: AutomationScheduleRepositoryShape["complete"] = (input) =>
    mapAutomationSchedulePersistenceError("complete")(completeSchedule(input));

  const deleteScheduleById: AutomationScheduleRepositoryShape["delete"] = (input) =>
    mapAutomationSchedulePersistenceErrorAllowNotFound("delete")(deleteSchedule(input));

  return {
    updateNextRun,
    pause,
    resume,
    complete,
    delete: deleteScheduleById,
    getOwningAutomationId,
  } satisfies Partial<AutomationScheduleRepositoryShape>;
});

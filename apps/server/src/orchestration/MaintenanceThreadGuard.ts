import { LOCAL_EXECUTION_TARGET_ID } from "@bigbud/contracts/core/baseSchemas";
import type { OrchestrationCommand } from "@bigbud/contracts/orchestration/orchestration.commands.ts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

import { OrchestrationCommandInvariantError } from "./Errors.ts";

/** Repair-bound children never enter the ordinary orchestration/provider command path. */
export const guardMaintenanceThreadCommand = Effect.fn("guardMaintenanceThreadCommand")(function* (
  sql: SqlClient.SqlClient,
  command: OrchestrationCommand,
) {
  if (!("threadId" in command)) return;
  const binding = yield* sql<{
    readonly repairJobId: string;
    readonly state: string;
    readonly createCommandId: string;
    readonly childProjectId: string;
    readonly modelSelectionJson: string | null;
  }>`
      SELECT repair_job_id AS "repairJobId", state,
        create_command_id AS "createCommandId", child_project_id AS "childProjectId",
        model_selection_json AS "modelSelectionJson"
      FROM maintenance_repair_jobs WHERE child_thread_id = ${command.threadId}
    `.pipe(
    Effect.mapError(
      () =>
        new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "Repair-thread isolation could not be verified.",
        }),
    ),
  );
  const row = binding[0];
  if (!row) return;
  const allowedCreate =
    command.type === "thread.create" &&
    command.commandId === row.createCommandId &&
    command.projectId === row.childProjectId &&
    command.title === "Maintenance repair" &&
    (command.purpose === undefined || command.purpose === "standard") &&
    command.providerRuntimeExecutionTargetId === LOCAL_EXECUTION_TARGET_ID &&
    command.workspaceExecutionTargetId === LOCAL_EXECUTION_TARGET_ID &&
    command.executionTargetId === LOCAL_EXECUTION_TARGET_ID &&
    command.branch === null &&
    command.worktreePath === null &&
    command.parentThread === undefined &&
    command.seedMessages === undefined &&
    row.state === "creating" &&
    row.modelSelectionJson === JSON.stringify(command.modelSelection);
  const allowedActivity =
    command.type === "thread.activity.append" &&
    (command.activity.kind === "maintenance.repair.started" ||
      command.activity.kind === "maintenance.result") &&
    command.commandId.startsWith("server:maintenance:");
  if (allowedCreate || allowedActivity) return;
  return yield* new OrchestrationCommandInvariantError({
    commandType: command.type,
    detail: "Maintenance repair threads are server-owned and cannot use ordinary chat commands.",
  });
});

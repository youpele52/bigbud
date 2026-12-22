import type { OrchestrationEvent } from "@bigbud/contracts";
import { ModelSelection } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { inferActorKind } from "./OrchestrationEventStore.utils.ts";

const OWNER = "local-profile";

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

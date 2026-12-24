import { registerWorkspacePins } from "../workspace-access/WorkspaceCatalogPins.ts";
import type { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import {
  WORKSPACE_ACCESS_METHODS as methods,
  type WorkspaceIsolationGet,
  type WorkspaceIsolationProvider,
  type WorkspaceCatalogSearch,
  type WorkspaceCatalogSelect,
  type WorkspacePathSelect,
  type WorkspaceIsolationSelect,
  type WorkspaceIsolationState,
} from "@bigbud/contracts/server/rpc.workspaceAccess.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { observeRpcEffect } from "../observability/RpcInstrumentation.ts";
import {
  makeWorkspaceCatalog,
  clearWorkspaceCatalog,
} from "../workspace-access/WorkspaceCatalog.ts";
import { WorkspaceTaskAccess } from "../workspace-access/WorkspaceTaskAccess.ts";
import { WorkspaceDestinationResolver } from "../workspace-access/WorkspaceDestinationResolver.ts";
import { WorkspaceIsolationSelection } from "../workspace-access/WorkspaceIsolationSelection.ts";
import type { WsRpcContext } from "./wsRpcContext.ts";
import { workspaceAccessUnavailable } from "./wsWorkspaceAccessAuthority.ts";

const unavailable: WorkspaceIsolationState = { available: false, selected: false };
const attributes = { "rpc.aggregate": "orchestration" } as const;
interface Dependencies {
  readonly orchestrationEngine: Pick<
    WsRpcContext["orchestrationEngine"],
    "resolveThreadOwnership" | "withWorkspaceBarrier"
  >;
  readonly providerService: {
    readonly listSessions: () => Effect.Effect<readonly { readonly threadId: ThreadId }[]>;
  };
}

// A desktop draft can precede its creation event. Its preference is not a workspace grant;
// first-turn admission still has to verify the real thread, provider, mode and local targets.
export const makeWsRpcWorkspaceIsolationHandlers = Effect.fn("makeWsRpcWorkspaceIsolationHandlers")(
  function* ({ orchestrationEngine: engine, providerService }: Dependencies) {
    const selection = Option.getOrUndefined(
      yield* Effect.serviceOption(WorkspaceIsolationSelection),
    );
    const access = Option.getOrUndefined(yield* Effect.serviceOption(WorkspaceTaskAccess));
    const resolver = Option.getOrUndefined(
      yield* Effect.serviceOption(WorkspaceDestinationResolver),
    );
    const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
    const inspect = Effect.fn("workspaceAccess.isolation")(function* (
      threadId: ThreadId,
      requested?: WorkspaceIsolationProvider,
      update?: boolean,
    ) {
      const provider = requested ?? "codex";
      if (
        !selection ||
        selection.disabled ||
        (!selection.endpointFor(provider) &&
          !(
            selection.confirmed(threadId) &&
            selection.providerFor(threadId) === provider &&
            update !== true
          )) ||
        !sql ||
        !engine.resolveThreadOwnership ||
        !engine.withWorkspaceBarrier ||
        (selection.active(threadId) && update !== undefined)
      )
        return unavailable;
      const owner = yield* engine.resolveThreadOwnership(threadId);
      if (owner.threadId !== threadId || (owner.status !== "absent" && owner.status !== "active"))
        return unavailable;
      if (requested && update === undefined && owner.status === "active") {
        // Report only a durable private binding, never infer an active session
        // from the preference of a draft or an unauthenticated renderer.
        const marker = {
          codex: "$.isolatedCodex",
          claudeAgent: "$.isolatedClaude",
          copilot: "$.isolatedCopilot",
          pi: "$.isolatedPi",
        }[provider];
        const established =
          yield* sql`SELECT 1 FROM provider_session_runtime r JOIN projection_threads t USING(thread_id)
         JOIN projection_projects p USING(project_id) WHERE t.thread_id=${threadId} AND t.project_id=${owner.projectId}
         AND t.archived_at IS NULL AND t.deleting_at IS NULL AND t.deleted_at IS NULL AND p.deleted_at IS NULL AND p.deleting_at IS NULL
         AND t.runtime_mode='approval-required' AND r.runtime_mode='approval-required' AND r.provider_name=${provider}
         AND json_extract(t.model_selection_json,'$.provider')=${provider} AND json_type(r.resume_cursor_json,${marker})='true'`;
        if (established.length === 1)
          return { available: false, selected: true, provider, established: true };
      }
      if (selection.active(threadId)) return unavailable;
      // Never wait on provider adapters inside the command barrier.
      const live = yield* providerService.listSessions();
      if (live.some((session) => session.threadId === threadId)) return unavailable;
      return yield* engine.withWorkspaceBarrier(
        Effect.gen(function* () {
          const history = yield* sql`SELECT 1 WHERE
 EXISTS(SELECT 1 FROM orchestration_events WHERE aggregate_kind='thread' AND stream_id=${threadId} AND event_type='thread.turn-start-requested') OR
 EXISTS(SELECT 1 FROM provider_session_runtime WHERE thread_id=${threadId}) OR
 EXISTS(SELECT 1 FROM projection_thread_sessions WHERE thread_id=${threadId}) OR
 EXISTS(SELECT 1 FROM projection_turns WHERE thread_id=${threadId}) OR
 EXISTS(SELECT 1 FROM projection_thread_messages WHERE thread_id=${threadId})`;
          if (history.length) return unavailable;
          if (owner.status === "absent") {
            const persisted =
              yield* sql`SELECT 1 FROM projection_threads WHERE thread_id=${threadId}`;
            if (persisted.length) return unavailable;
          } else {
            const fresh =
              yield* sql`SELECT 1 FROM projection_threads t JOIN projection_projects p USING(project_id)
 WHERE t.thread_id=${threadId} AND t.project_id=${owner.projectId}
 AND t.archived_at IS NULL AND t.deleting_at IS NULL AND t.deleted_at IS NULL AND p.deleted_at IS NULL
 AND t.latest_turn_id IS NULL AND t.pending_turn_start_json IS NULL AND t.parent_thread_id IS NULL
 AND t.fork_point_message_id IS NULL AND json_array_length(t.queued_prompts_json)=0
 AND t.runtime_mode='approval-required' AND json_extract(t.model_selection_json,'$.provider')=${provider}
 AND t.execution_target_id='local' AND p.execution_target_id='local'
 AND COALESCE(t.provider_runtime_execution_target_id,'local')='local'
 AND COALESCE(t.workspace_execution_target_id,'local')='local'
 AND COALESCE(p.provider_runtime_execution_target_id,'local')='local'
 AND COALESCE(p.workspace_execution_target_id,'local')='local'`;
            if (!fresh.length) return unavailable;
          }
          if (selection.active(threadId)) return unavailable;
          const chosen = selection.providerFor(threadId);
          if (chosen && chosen !== provider) return { ...unavailable, provider: chosen };
          if (update !== undefined && !(yield* selection.confirm(sql, threadId, update, provider)))
            return unavailable;
          if (update === false && access && resolver?.localOwner)
            yield* sql.afterCommit(
              Effect.sync(() =>
                clearWorkspaceCatalog(access, {
                  backendId: resolver.localOwner!.backendId,
                  threadId,
                }),
              ),
            );
          return {
            available: true,
            selected: update ?? selection.selected(threadId),
            ...(requested ? { provider } : {}),
          };
        }),
      );
    });
    if (access && resolver && sql && selection)
      registerWorkspacePins(access, { resolver, sql, isolation: selection });
    const catalog =
      access && resolver && sql && selection
        ? makeWorkspaceCatalog(access, resolver, (caller, lookup) =>
            Effect.gen(function* () {
              const threadId = caller.threadId as ThreadId;
              const provider = selection.providerFor(threadId);
              if (!provider || !engine.resolveThreadOwnership) return false;
              // A selected draft can browse metadata. A reference can only be consumed by
              // its persisted, activated thread, never via a draft-only eligibility check.
              if (!selection.active(threadId))
                return !lookup && (yield* inspect(threadId, provider)).selected;
              const owner = yield* engine.resolveThreadOwnership(threadId);
              if (owner.status !== "active" || owner.threadId !== threadId) return false;
              const rows =
                yield* sql`SELECT 1 FROM projection_threads t JOIN projection_projects p USING(project_id)
        WHERE t.thread_id=${threadId} AND t.project_id=${owner.projectId} AND t.deleted_at IS NULL AND t.deleting_at IS NULL
          AND t.archived_at IS NULL AND p.deleted_at IS NULL AND p.deleting_at IS NULL
          AND t.runtime_mode='approval-required' AND json_extract(t.model_selection_json,'$.provider')=${provider}
          AND COALESCE(t.provider_runtime_execution_target_id,'local')='local'`;
              return rows.length === 1 && selection.active(threadId);
            }).pipe(Effect.orElseSucceed(() => false)),
          )
        : undefined;
    return {
      [methods.catalog]: (input: WorkspaceCatalogSearch) =>
        observeRpcEffect(
          methods.catalog,
          catalog?.search(input) ?? Effect.succeed(null),
          attributes,
        ),
      [methods.selectPath]: (input: WorkspacePathSelect) =>
        observeRpcEffect(
          methods.selectPath,
          catalog?.selectPath(input) ?? Effect.succeed(null),
          attributes,
        ),
      [methods.selectProject]: (input: WorkspaceCatalogSelect) =>
        observeRpcEffect(
          methods.selectProject,
          catalog?.selectProject(input) ?? Effect.succeed(null),
          attributes,
        ),
      [methods.isolation]: ({ threadId, provider }: WorkspaceIsolationGet) =>
        observeRpcEffect(
          methods.isolation,
          Effect.mapError(inspect(threadId, provider), workspaceAccessUnavailable),
          attributes,
        ),
      [methods.selectIsolation]: ({ threadId, provider, selected }: WorkspaceIsolationSelect) =>
        observeRpcEffect(
          methods.selectIsolation,
          Effect.mapError(inspect(threadId, provider, selected), workspaceAccessUnavailable),
          attributes,
        ),
    };
  },
);

import type {
  WorkspaceAccessGet,
  WorkspaceAccessRevoke,
  WorkspaceAccessAnswer,
} from "@bigbud/contracts/orchestration/orchestration.workspaceAccess.ts";
import { WORKSPACE_ACCESS_METHODS as methods } from "@bigbud/contracts/server/rpc.workspaceAccess.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { observeRpcEffect, observeRpcStream } from "../observability/RpcInstrumentation.ts";
import { makeWorkspaceAccessView } from "../workspace-access/WorkspaceAccessView.ts";
import { workspaceAccessInvalidations } from "../workspace-access/WorkspaceAccessView.events.ts";
import { WorkspaceAccessAnswerAdmission } from "../workspace-access/WorkspaceAccessView.runtime.ts";
import { WorkspaceTaskAccess } from "../workspace-access/WorkspaceTaskAccess.ts";
import { WorkspaceDestinationResolver } from "../workspace-access/WorkspaceDestinationResolver.ts";
import { workspaceAccessUnavailable } from "./wsWorkspaceAccessAuthority.ts";
import type { WsRpcContext } from "./wsRpcContext.ts";

const aggregate = { "rpc.aggregate": "orchestration" } as const;
const unavailable = Effect.fail(workspaceAccessUnavailable());
export const makeWsRpcWorkspaceAccessHandlers = Effect.fn("makeWsRpcWorkspaceAccessHandlers")(
  function* ({
    orchestrationEngine,
  }: {
    readonly orchestrationEngine: Pick<
      WsRpcContext["orchestrationEngine"],
      "resolveThreadOwnership"
    >;
  }) {
    const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
    const access = Option.getOrUndefined(yield* Effect.serviceOption(WorkspaceTaskAccess));
    const resolver = Option.getOrUndefined(
      yield* Effect.serviceOption(WorkspaceDestinationResolver),
    );
    const admission = Option.getOrUndefined(
      yield* Effect.serviceOption(WorkspaceAccessAnswerAdmission),
    );
    const backendId = resolver?.localOwner?.backendId;
    const scoped = ({ threadId }: WorkspaceAccessGet) => {
      if (!sql || !backendId || !access) return null;
      const caller = { backendId, threadId };
      const authenticate = Effect.map(
        Effect.suspend(
          () => orchestrationEngine.resolveThreadOwnership?.(threadId) ?? Effect.succeed(null),
        ),
        (owner) => (owner?.status === "active" && owner.threadId === threadId ? caller : null),
      );
      const view = makeWorkspaceAccessView(sql, access, authenticate, true);
      const visible = Effect.gen(function* () {
        const rows =
          yield* sql`SELECT 1 FROM workspace_tasks t JOIN projection_threads p USING(thread_id)
 WHERE t.thread_id=${threadId} AND t.backend_id=${backendId} AND p.deleted_at IS NULL LIMIT 1`;
        return rows.length > 0 && (yield* authenticate) !== null;
      });
      return { caller, view, visible, access };
    };
    const get = Effect.fn("workspaceAccess.get")(function* (input: WorkspaceAccessGet) {
      const scope = scoped(input);
      if (!scope || !(yield* scope.visible)) return null;
      const state = yield* scope.view.get(input);
      if (!state.task && !state.activities.length) return null;
      // A pending task remains revocable, but do not offer an answer action without trusted admission.
      if (!admission && state.task?.question) {
        const { question: _question, ...task } = state.task;
        const readOnly: typeof state = { ...state, task };
        return readOnly;
      }
      return state;
    });
    const revoke = Effect.fn("workspaceAccess.revoke")(function* (input: WorkspaceAccessRevoke) {
      const scope = scoped(input);
      if (!scope) return yield* unavailable;
      return yield* scope.view.revoke(input);
    });
    const answer = Effect.fn("workspaceAccess.answer")(function* ({
      threadId,
      taskId,
      revision,
      questionId,
      optionId,
    }: WorkspaceAccessAnswer) {
      const input = { threadId, taskId, revision, questionId, optionId };
      const scope = scoped(input);
      if (!scope || !admission || !(yield* scope.visible)) return yield* unavailable;
      const task = (yield* scope.view.get(input)).task;
      if (
        task?.taskId !== taskId ||
        task.revision !== revision ||
        task.question?.questionId !== questionId ||
        !task.question.options.some((option) => option.optionId === optionId)
      )
        return yield* unavailable;
      const trusted = yield* admission.answerContext({
        ...input,
        backendId: scope.caller.backendId,
      });
      if (!trusted) return yield* unavailable;
      return yield* scope.view.answer(input, trusted);
    });
    const subscribe = (input: WorkspaceAccessGet) => {
      const scope = scoped(input);
      if (!scope) return Stream.never;
      return workspaceAccessInvalidations(scope.access, scope.caller).pipe(
        Stream.mapEffect(() => scope.visible),
        Stream.filter(Boolean),
        Stream.map(() => ({ threadId: input.threadId })),
        Stream.mapError(workspaceAccessUnavailable),
      );
    };
    return {
      [methods.get]: (input: WorkspaceAccessGet) =>
        observeRpcEffect(
          methods.get,
          Effect.mapError(get(input), workspaceAccessUnavailable),
          aggregate,
        ),
      [methods.revoke]: (input: WorkspaceAccessRevoke) =>
        observeRpcEffect(
          methods.revoke,
          Effect.mapError(revoke(input), workspaceAccessUnavailable),
          aggregate,
        ),
      [methods.answer]: (input: WorkspaceAccessAnswer) =>
        observeRpcEffect(
          methods.answer,
          Effect.mapError(answer(input), workspaceAccessUnavailable),
          aggregate,
        ),
      [methods.subscribe]: (input: WorkspaceAccessGet) =>
        observeRpcStream(methods.subscribe, subscribe(input), aggregate),
    };
  },
);

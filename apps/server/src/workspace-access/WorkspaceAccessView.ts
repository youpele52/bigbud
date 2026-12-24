import { createHash } from "node:crypto";
import { activeReferences } from "./WorkspaceContinuity.ts";
import { workspaceCopyProgress } from "./WorkspaceProgress.ts";
import { workspaceProposals } from "./WorkspaceProposal.ts";
import { posix, win32 } from "node:path";
import type { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import {
  WorkspaceAccessSnapshot,
  type WorkspaceAccessGet,
  type WorkspaceAccessAnswer,
  type WorkspaceAccessRevoke,
} from "@bigbud/contracts/orchestration/orchestration.workspaceAccess.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { decodeSnapshot, deny, present, snapshot } from "./WorkspaceTaskAccess.store.ts";
import type { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import type {
  Caller,
  Grant,
  Origin,
  PendingTurn,
  Receipt,
  Task,
  Turn,
} from "./WorkspaceTaskAccess.types.ts";

type ViewTask = NonNullable<WorkspaceAccessSnapshot["task"]>;

/** Supplied by trusted admission, never part of a client answer. */
export type WorkspaceAnswerContext = {
  readonly revalidate: (choice: Grant) => Effect.Effect<Grant | null>;
} & (
  | (Turn & {
      readonly origin: Origin;
      readonly admitted: (turn: PendingTurn) => Effect.Effect<void>;
    })
  | {
      /** Enqueue the authenticated choice; only the real resulting turn may admit it. */
      readonly submit: (choice: Grant) => Effect.Effect<void, Error>;
    }
);

function target({ destination, operation }: Grant) {
  const { owner, canonicalRoot, suffix } = destination;
  const path = owner.platform === "win32" ? win32 : posix;
  const label = operation.startsWith("copy:read:")
    ? "Copy from"
    : operation.startsWith("copy:create:")
      ? "Copy to new file"
      : operation;
  return {
    hostIdentity: owner.hostIdentity,
    path: path.join(canonicalRoot, ...suffix),
    operation: label,
  };
}

// A stable reference, not authority. Rebuild only from the current persisted challenge.
const optionId = (questionId: string, grant: Grant) =>
  Effect.map(snapshot(grant), (value) =>
    createHash("sha256").update(questionId).update(value).digest("hex"),
  );

const project = Effect.fn("WorkspaceAccessView.project")(function* (
  threadId: ThreadId,
  task: Task,
) {
  const { taskId, revision, status, challengeId, grants } = task;
  const ref = { threadId, taskId, revision };
  if (status === "pending") {
    if (!challengeId) return yield* deny("missing question");
    const options = yield* Effect.forEach(grants, (grant) =>
      Effect.map(optionId(challengeId, grant), (id) => ({ ...target(grant), optionId: id })),
    );
    return {
      ...ref,
      status,
      grants: [],
      question: {
        questionId: challengeId,
        prompt: "Which workspace and operation did you mean?",
        options,
      },
    } satisfies ViewTask;
  }
  if (status !== "active" && status !== "waiting" && status !== "suspended") return null;
  return {
    ...ref,
    status,
    grants: grants.map((grant) => Object.assign(target(grant), { scope: grant.destination.scope })),
  } satisfies ViewTask;
});

/** Bind to a server-authenticated backend and thread. Recheck membership on every call.
 * No RPC, subscription, attachment capability or provider tool is registered here. */
export function makeWorkspaceAccessView(
  sql: SqlClient.SqlClient,
  access: typeof WorkspaceTaskAccess.Service,
  authenticate: Effect.Effect<Caller | null>,
  includeReferences = false,
) {
  const verify = Effect.fn("WorkspaceAccessView.verify")(function* (threadId: ThreadId) {
    const caller = yield* authenticate;
    if (!caller || caller.threadId !== threadId || !present(threadId, caller.backendId))
      return yield* deny("unauthorized caller");
    return { threadId, backendId: caller.backendId };
  });
  const read = Effect.fn("WorkspaceAccessView.read")(function* ({
    threadId,
    backendId,
  }: WorkspaceAccessGet & Caller) {
    const member =
      yield* sql`SELECT 1 FROM projection_threads WHERE thread_id=${threadId} AND deleted_at IS NULL`;
    if (!member.length) return yield* deny("thread unavailable");
    const [active] = yield* sql<{
      task_id: string;
    }>`SELECT task_id FROM workspace_tasks WHERE backend_id=${backendId} AND thread_id=${threadId} AND status IN ('pending','active','waiting','suspended')`;
    const currentTask = active
      ? yield* access.inspect({ backendId, threadId, taskId: active.task_id })
      : null;
    const task = currentTask ? yield* project(threadId, currentTask) : null;
    const references = includeReferences && currentTask ? activeReferences(currentTask) : [];
    const rows = yield* sql<{
      task_id: string;
      revision: number;
      snapshot: string;
      invocation_id: string;
      status: Receipt["status"] | "revoked";
    }>`
 SELECT r.task_id,r.revision,r.snapshot,r.invocation_id,
 CASE WHEN r.status='reserved' AND r.revision<>t.revision THEN 'revoked' ELSE r.status END AS status
 FROM workspace_tasks t JOIN workspace_task_receipts r USING(task_id)
 WHERE t.backend_id=${backendId} AND t.thread_id=${threadId}
 ORDER BY r.updated_at DESC,r.rowid DESC LIMIT 50`;
    const activities = yield* Effect.forEach(rows, (row) =>
      Effect.map(decodeSnapshot(row.snapshot), (grant) => {
        const progress =
          currentTask?.status === "active" &&
          currentTask.taskId === row.task_id &&
          currentTask.revision === row.revision &&
          row.status === "dispatched"
            ? workspaceCopyProgress(access, currentTask, row.invocation_id)
            : undefined;
        return {
          ...target(grant),
          invocationId: row.invocation_id,
          status: row.status,
          ...(progress ? { progress } : {}),
        };
      }),
    );
    const proposals =
      task?.status === "active" ? workspaceProposals(access, { backendId, ...task }) : [];
    const latest = proposals.at(-1);
    const proposal = latest && {
      path: latest.path,
      hostIdentity: latest.hostIdentity,
      original: latest.original,
      replacement: latest.replacement,
      version: latest.version,
    };
    const result: WorkspaceAccessSnapshot = {
      threadId,
      task,
      activities,
      ...(proposal ? { proposal, proposals } : {}),
      ...(references.length ? { references } : {}),
    };
    if (!Schema.is(WorkspaceAccessSnapshot)(result)) return yield* deny("invalid access snapshot");
    return result;
  }, sql.withTransaction);
  const get = (input: WorkspaceAccessGet) => Effect.flatMap(verify(input.threadId), read);
  const refresh = Effect.fn("WorkspaceAccessView.refresh")(function* (
    caller: WorkspaceAccessGet & Caller,
  ) {
    const current = yield* verify(caller.threadId);
    if (current.backendId !== caller.backendId) return yield* deny("caller changed");
    return yield* read(current);
  });
  const revoke = Effect.fn("WorkspaceAccessView.revoke")(function* (input: WorkspaceAccessRevoke) {
    const caller = yield* verify(input.threadId);
    yield* access.revoke({ ...caller, taskId: input.taskId, revision: input.revision });
    return yield* refresh(caller);
  });
  const answer = Effect.fn("WorkspaceAccessView.answer")(function* (
    input: WorkspaceAccessAnswer,
    context: WorkspaceAnswerContext,
  ) {
    const caller = yield* verify(input.threadId);
    const task = yield* access.inspect({ ...caller, taskId: input.taskId });
    if (
      task.status !== "pending" ||
      task.revision !== input.revision ||
      task.challengeId !== input.questionId
    )
      return yield* deny("stale question");
    const options = yield* Effect.forEach(task.grants, (grant) =>
      optionId(input.questionId, grant),
    );
    const selected = task.grants[options.indexOf(input.optionId)];
    if (!selected) return yield* deny("unknown option");
    const fresh = yield* context.revalidate(selected);
    if (!fresh || (yield* optionId(input.questionId, fresh)) !== input.optionId)
      return yield* deny("destination changed");
    const current = yield* verify(input.threadId);
    if (current.backendId !== caller.backendId) return yield* deny("caller changed");
    if ("submit" in context) {
      yield* context.submit(fresh);
      return yield* refresh(caller);
    }
    const turn = yield* access.answer({
      ...caller,
      taskId: task.taskId,
      revision: task.revision,
      challengeId: input.questionId,
      origin: context.origin,
      sessionEpoch: context.sessionEpoch,
      turnId: context.turnId,
      choice: fresh,
    });
    yield* context.admitted(turn);
    return yield* refresh(caller);
  });
  return { get, revoke, answer };
}

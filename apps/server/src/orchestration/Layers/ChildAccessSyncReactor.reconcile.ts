/**
 * One-time reconcile of children that existed before access following (plan step 6).
 *
 * A live child is "set by you" when its history holds a user-issued Access change that
 * actually changed its access and was not part of a turn start or message send
 * (`ChildAccessSyncReactor.reconcile.history.ts`). Such a child is marked with a `user`
 * access event; every other child follows and is synced to its parent once. Children whose
 * history already carries an `accessSource` were classified live: their flag is kept, and a
 * follower is still synced, since propagation skipped it until now.
 *
 * While the reconcile runs, the live handler never syncs a child it has not classified yet
 * (`ChildAccessSyncReactor.gate.ts`): one child is reconciled at a time under the gate's lock.
 *
 * Pages of at most 200 threads, with durable progress in `thread_access_follow_reconcile`
 * (migration 215), so a restart resumes where it stopped and a finished run never repeats.
 *
 * @module ChildAccessSyncReactor.reconcile
 */
import { CommandId, ThreadId } from "@bigbud/contracts";
import { isLiveThread } from "@bigbud/shared/threadAccess";
import { Effect } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { THREAD_ACCESS_RECONCILE_USER_COMMAND_PREFIX } from "../deciderThreads.access.ts";
import { getOrchestrationThread } from "../Services/OrchestrationEngine.ts";
import { seedAccessGroups } from "../threadAccess.groups.ts";
import { threadAccessState } from "../threadAccess.logic.ts";
import type { ChildAccessSyncHandler } from "./ChildAccessSyncReactor.events.ts";
import {
  classifyAccessHistory,
  readAccessHistory,
} from "./ChildAccessSyncReactor.reconcile.history.ts";
import type { ChildAccessSyncDeps } from "./ChildAccessSyncReactor.sync.ts";

export const CHILD_ACCESS_RECONCILE_PAGE_SIZE = 200;
export const CHILD_ACCESS_RECONCILE_TRIGGER = "reconcile";

type ReconcileDeps = ChildAccessSyncDeps & {
  readonly sql: SqlClient.SqlClient;
  readonly handler: Pick<ChildAccessSyncHandler, "syncFromParent" | "reconcileGate">;
};

const readState = (sql: SqlClient.SqlClient) =>
  sql<{ readonly afterThreadId: string; readonly completed: number }>`
    SELECT after_thread_id AS "afterThreadId", completed
    FROM thread_access_follow_reconcile WHERE id = 1
  `.pipe(Effect.map((rows) => rows[0]));

const readPage = (sql: SqlClient.SqlClient, afterThreadId: string, limit: number) =>
  sql<{ readonly threadId: string }>`
    SELECT t.thread_id AS "threadId"
    FROM projection_threads t
    WHERE t.parent_thread_id IS NOT NULL
      AND t.deleted_at IS NULL
      AND t.deleting_at IS NULL
      AND t.thread_id > ${afterThreadId}
    ORDER BY t.thread_id
    LIMIT ${limit}
  `;

const reconcileChild = Effect.fn("reconcileChild")(function* (
  deps: ReconcileDeps,
  threadId: string,
  now: string,
) {
  const child = yield* getOrchestrationThread(deps.engine, ThreadId.make(threadId));
  if (!isLiveThread(child)) return;
  const groups = seedAccessGroups(threadAccessState(child).provider);
  const verdict = classifyAccessHistory(groups, yield* readAccessHistory(deps.sql, threadId));
  if (verdict !== "user") {
    if (child.accessFollowsParent !== false) {
      yield* deps.handler.syncFromParent(child, CHILD_ACCESS_RECONCILE_TRIGGER, now);
    }
    return;
  }
  if (child.accessFollowsParent === false) return;
  // Keeps the level; the decider stamps `user` from this command ID.
  yield* deps.engine.dispatch({
    type: "thread.runtime-mode.set",
    commandId: CommandId.make(`${THREAD_ACCESS_RECONCILE_USER_COMMAND_PREFIX}${child.id}`),
    threadId: child.id,
    runtimeMode: child.runtimeMode,
    createdAt: now,
  });
});

/** Reconciles one page; returns true once every existing child has been handled. */
export const reconcileExistingChildrenPage = Effect.fn("reconcileExistingChildrenPage")(function* (
  deps: ReconcileDeps & { readonly pageSize?: number },
) {
  const { sql } = deps;
  const gate = deps.handler.reconcileGate;
  const state = yield* readState(sql);
  if (!state || state.completed === 1) {
    gate.complete();
    return true;
  }
  const pageSize = deps.pageSize ?? CHILD_ACCESS_RECONCILE_PAGE_SIZE;
  const rows = yield* readPage(sql, state.afterThreadId, pageSize);
  const now = new Date().toISOString();
  for (const row of rows) {
    // One child's failure (a retired provider, a refused command) never blocks the rest.
    yield* gate.exclusive(
      reconcileChild(deps, row.threadId, now).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("child access reconcile skipped a thread", {
            threadId: row.threadId,
            cause: String(cause),
          }),
        ),
        Effect.andThen(Effect.sync(() => gate.classified(row.threadId))),
      ),
    );
  }
  const done = rows.length < pageSize;
  yield* sql`
      UPDATE thread_access_follow_reconcile
      SET after_thread_id = ${rows.at(-1)?.threadId ?? state.afterThreadId},
        completed = ${done ? 1 : 0},
        updated_at = ${now}
      WHERE id = 1
    `;
  if (done) gate.complete();
  return done;
});

/**
 * Closes the handler's gate before any event is handled when the reconcile is unfinished.
 * If its progress cannot be read, the gate closes over every child: a sync that waits for the
 * next start is safer than one that overwrites a level the user set by hand.
 */
export const prepareReconcileGate = Effect.fn("prepareReconcileGate")(function* (
  deps: Pick<ReconcileDeps, "sql" | "handler">,
) {
  const gate = deps.handler.reconcileGate;
  const state = yield* readState(deps.sql).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("child access reconcile progress unavailable", {
        cause: String(cause),
      }).pipe(Effect.as({ afterThreadId: "", completed: 0 })),
    ),
  );
  if (state && state.completed !== 1) gate.close(state.afterThreadId);
});

/** Runs the reconcile to completion; a failure is logged and retried on the next start. */
export const runExistingChildrenReconcile = Effect.fn("runExistingChildrenReconcile")(
  function* (deps: Parameters<typeof reconcileExistingChildrenPage>[0]) {
    while (!(yield* reconcileExistingChildrenPage(deps))) {
      yield* Effect.yieldNow;
    }
  },
  Effect.catchCause((cause) =>
    Effect.logWarning("child access reconcile stopped; it resumes on the next start", {
      cause: String(cause),
    }),
  ),
);

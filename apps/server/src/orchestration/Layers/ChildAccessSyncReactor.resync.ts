/**
 * Startup re-sync of following children whose level drifted from their parent's.
 *
 * A child that was busy when its parent's access changed waits in the handler's in-memory
 * deferred set, which a restart loses; the one-time reconcile does not revisit it either.
 * Every start therefore runs one indexed query for live, following children whose level
 * differs from their live parent's and syncs each through the normal path (a busy child is
 * deferred again, never interrupted). Equal levels with different native access options
 * are left to the parent's next access change, which keeps the query cheap.
 *
 * The trigger is derived from both threads' `updated_at`, so restarting without any change
 * dispatches nothing new. A refusal notice bumps the child's `updated_at`, so a child whose
 * latest access notice already refused the parent's current level at the child's current
 * level is skipped: a provider that cannot follow is not warned again on every start.
 *
 * @module ChildAccessSyncReactor.resync
 */
import { ThreadId } from "@bigbud/contracts";
import { isLiveThread } from "@bigbud/shared/threadAccess";
import { Effect } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { getOrchestrationThread } from "../Services/OrchestrationEngine.ts";
import type { ChildAccessSyncHandler } from "./ChildAccessSyncReactor.events.ts";
import type { ChildAccessSyncDeps } from "./ChildAccessSyncReactor.sync.ts";

interface DivergedChildRow {
  readonly threadId: string;
  readonly parentUpdatedAt: string;
  readonly childUpdatedAt: string;
  readonly parentRuntimeMode: string;
  readonly childRuntimeMode: string;
}

const readDivergedChildren = (sql: SqlClient.SqlClient) =>
  sql<DivergedChildRow>`
    SELECT
      c.thread_id AS "threadId",
      p.updated_at AS "parentUpdatedAt",
      c.updated_at AS "childUpdatedAt",
      p.runtime_mode AS "parentRuntimeMode",
      c.runtime_mode AS "childRuntimeMode"
    FROM projection_threads c
    JOIN projection_threads p ON p.thread_id = c.parent_thread_id
    WHERE c.parent_thread_id IS NOT NULL
      AND c.access_follows_parent = 1
      AND c.deleted_at IS NULL
      AND c.deleting_at IS NULL
      AND p.deleted_at IS NULL
      AND p.deleting_at IS NULL
      AND c.runtime_mode <> p.runtime_mode
    ORDER BY c.thread_id
  `;

/** The child's latest access notice (`ChildAccessSyncReactor.sync.ts`), if any. */
const readLatestAccessNotice = (sql: SqlClient.SqlClient, threadId: string) =>
  sql<{
    readonly kind: string;
    readonly runtimeMode: string | null;
    readonly parentRuntimeMode: string | null;
  }>`
    SELECT
      a.kind AS "kind",
      json_extract(a.payload_json, '$.runtimeMode') AS "runtimeMode",
      json_extract(a.payload_json, '$.parentRuntimeMode') AS "parentRuntimeMode"
    FROM projection_thread_activities a
    WHERE a.thread_id = ${threadId}
      AND a.kind IN ('thread.access.synced', 'thread.access.sync-failed')
    ORDER BY a.created_at DESC, a.sequence DESC
    LIMIT 1
  `.pipe(Effect.map((rows) => rows[0]));

type ResyncDeps = ChildAccessSyncDeps & {
  readonly sql: SqlClient.SqlClient;
  readonly handler: Pick<ChildAccessSyncHandler, "syncFromParent">;
};

const resyncChild = Effect.fn("resyncChild")(function* (
  deps: ResyncDeps,
  row: DivergedChildRow,
  now: string,
) {
  const notice = yield* readLatestAccessNotice(deps.sql, row.threadId);
  if (
    notice?.kind === "thread.access.sync-failed" &&
    notice.parentRuntimeMode === row.parentRuntimeMode &&
    notice.runtimeMode === row.childRuntimeMode
  ) {
    return;
  }
  const child = yield* getOrchestrationThread(deps.engine, ThreadId.make(row.threadId));
  if (!isLiveThread(child)) return;
  const trigger = `startup:${row.parentUpdatedAt}:${row.childUpdatedAt}`;
  yield* deps.handler.syncFromParent(child, trigger, now);
});

/** Syncs every following child whose level differs from its parent's; failures are logged. */
export const resyncDivergedChildren = Effect.fn("resyncDivergedChildren")(
  function* (deps: ResyncDeps) {
    const now = new Date().toISOString();
    for (const row of yield* readDivergedChildren(deps.sql)) {
      yield* resyncChild(deps, row, now).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("child access re-sync skipped a thread", {
            threadId: row.threadId,
            cause: String(cause),
          }),
        ),
      );
    }
  },
  Effect.catchCause((cause) =>
    Effect.logWarning("child access re-sync stopped", { cause: String(cause) }),
  ),
);

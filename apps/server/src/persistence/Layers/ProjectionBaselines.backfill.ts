import { Effect } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { OBSERVABLE_ESTIMATOR_VERSION } from "../../orchestration/usageObservable.ts";

/** Whether a message has no token estimate, or one from an older estimator. */
export const hasOutdatedMessageEstimates = (sql: SqlClient.SqlClient) =>
  sql`SELECT 1 FROM projection_thread_messages
    WHERE observable_token_count IS NULL
      OR observable_estimator_version IS NOT ${OBSERVABLE_ESTIMATOR_VERSION} LIMIT 1`.pipe(
    Effect.map((rows) => rows.length > 0),
  );

/**
 * The startup backfill that still has to rewrite projection rows, or `null`. A baseline captured
 * before it finishes would not match a later one. Message estimates are checked row by row: their
 * `completed` flag can still be 1 from a run with an older estimator.
 */
export const pendingBaselineBackfill = Effect.fn("pendingBaselineBackfill")(function* (
  sql: SqlClient.SqlClient,
) {
  const contributions = yield* sql`SELECT 1 FROM projection_usage_backfill_state
    WHERE completed = 0 LIMIT 1`;
  if (contributions.length > 0) return "usage contributions" as const;
  return (yield* hasOutdatedMessageEstimates(sql)) ? ("message token estimates" as const) : null;
});

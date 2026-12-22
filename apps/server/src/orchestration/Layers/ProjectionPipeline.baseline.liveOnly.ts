/**
 * Leaves projection data that no event produces out of the baseline comparison.
 *
 * Baselines store everything, because they are the only recovery copy. Before a replayed
 * workspace is hashed, its live-only values are replaced by the candidate's, and threads the live
 * database purged without an event are removed.
 *
 * @module ProjectionPipeline.baseline.liveOnly
 */
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { Effect } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { copyBaselinePayloadRows } from "../../persistence/ProjectionBaselineRows.ts";
import { PROJECTION_THREADS_LIVE_ONLY_COLUMNS } from "../../persistence/ProjectionBaselineSchema.ts";
import type { BaselinePayloadSource } from "../../persistence/Services/ProjectionBaselines.ts";
import type { ProjectionThreadRepositoryShape } from "../../persistence/Services/ProjectionThreads.ts";

/** Reads `candidateRows` from the live database, so it must not run inside a transaction. */
export const alignLiveOnlyProjections = Effect.fn("alignLiveOnlyProjections")(function* (input: {
  readonly candidateId: number;
  readonly candidateRows: BaselinePayloadSource;
  readonly workspaceSql: SqlClient.SqlClient;
  readonly threads: Pick<ProjectionThreadRepositoryShape, "deleteById">;
}) {
  const sql = input.workspaceSql;
  const table = "projection_threads";
  yield* copyBaselinePayloadRows(input.candidateRows, sql, input.candidateId, [table]);
  yield* sql`CREATE TEMP TABLE IF NOT EXISTS projection_baseline_candidate_threads (
    thread_id TEXT PRIMARY KEY, row_json TEXT NOT NULL)`;
  yield* sql`DELETE FROM temp.projection_baseline_candidate_threads`;
  yield* sql`INSERT INTO temp.projection_baseline_candidate_threads (thread_id, row_json)
    SELECT json_extract(row_json, '$.thread_id'), row_json FROM projection_baseline_rows
    WHERE baseline_id = ${input.candidateId} AND table_name = ${table}`;

  // `SoftDeletedThreadPurge` removes soft-deleted threads, and `deleteProjectDependents` the
  // leftovers of a deleted project. Any other missing thread stays a mismatch.
  const purged = yield* sql<{ readonly threadId: string }>`
    SELECT thread_id AS "threadId" FROM projection_threads AS thread
    WHERE NOT EXISTS (SELECT 1 FROM temp.projection_baseline_candidate_threads AS candidate
        WHERE candidate.thread_id = thread.thread_id)
      AND (thread.deleted_at IS NOT NULL OR (
        thread.project_id <> '__chats__' AND NOT EXISTS (
          SELECT 1 FROM projection_projects AS project
          WHERE project.project_id = thread.project_id)))`;
  for (const row of purged) {
    const threadId = ThreadId.make(row.threadId);
    yield* input.threads.deleteById({ threadId, threadIds: [threadId] });
  }

  yield* sql.unsafe(
    `UPDATE projection_threads SET ${PROJECTION_THREADS_LIVE_ONLY_COLUMNS.map(
      (column) => `${column} = json_extract(candidate.row_json, '$.${column}')`,
    ).join(", ")}
     FROM temp.projection_baseline_candidate_threads AS candidate
     WHERE candidate.thread_id = projection_threads.thread_id`,
  );
  yield* sql`DROP TABLE temp.projection_baseline_candidate_threads`;
});

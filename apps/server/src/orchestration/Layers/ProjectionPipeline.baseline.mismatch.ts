/**
 * Names what differs when a replayed workspace does not reproduce a baseline candidate.
 *
 * The report holds table names, column names and counts only. It never holds cell values: rows
 * contain conversation text, titles and paths.
 *
 * @module ProjectionPipeline.baseline.mismatch
 */
import { Effect } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { captureBaselineRows } from "../../persistence/Layers/ProjectionBaselines.capture.ts";
import {
  hasBaselineSurrogateKey,
  primaryKeyColumns,
  readBaselineTableColumns,
} from "../../persistence/Layers/ProjectionBaselines.restore.ts";
import {
  BASELINE_SCRATCH_ID,
  copyBaselinePayloadRows,
  digestBaselinePayload,
  storedBaselinePayloadSource,
} from "../../persistence/ProjectionBaselineRows.ts";
import { PROJECTION_BASELINE_TABLES } from "../../persistence/ProjectionBaselineSchema.ts";
import type {
  BaselinePayloadSource,
  ProjectionBaseline,
} from "../../persistence/Services/ProjectionBaselines.ts";

/** Row pairs compared per statement; message rows can be large. */
const MISMATCH_PAGE_ROWS = 100;

interface BaselineTableMismatch {
  readonly table: string;
  /** Rows only the live candidate has. */
  readonly onlyInCandidate: number;
  /** Rows only the replay produced. */
  readonly onlyInReplay: number;
  /** Rows both have, with at least one different column. */
  readonly changedRows: number;
  /** How many changed rows differ in each column. */
  readonly columns: Readonly<Record<string, number>>;
}

/** Columns that identify a row of `table`; a table without a stored key falls back to its turn. */
const keyColumns = Effect.fn("baselineMismatchKeyColumns")(function* (
  sql: SqlClient.SqlClient,
  table: string,
) {
  if (hasBaselineSurrogateKey(table)) return ["thread_id", "turn_id"];
  return primaryKeyColumns(yield* readBaselineTableColumns(sql, table)).map(
    (column) => column.name,
  );
});

const changedColumns = (leftJson: string, rightJson: string): ReadonlyArray<string> => {
  const left = JSON.parse(leftJson) as Record<string, unknown>;
  const right = JSON.parse(rightJson) as Record<string, unknown>;
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].filter(
    (column) =>
      Object.hasOwn(left, column) !== Object.hasOwn(right, column) ||
      !Object.is(left[column], right[column]),
  );
};

const compareTable = Effect.fn("compareBaselineTable")(function* (
  sql: SqlClient.SqlClient,
  table: string,
  candidateId: number,
) {
  const keys = yield* keyColumns(sql, table);
  const keyJson = `json_array(${keys.map((key) => `json_extract(row_json, '$.${key}')`).join(", ")})`;
  const sides = [
    ["candidate", candidateId, BASELINE_SCRATCH_ID],
    ["replay", BASELINE_SCRATCH_ID, candidateId],
  ] as const;
  for (const [side, own, other] of sides) {
    const temp = `projection_baseline_mismatch_${side}`;
    yield* sql.unsafe(`DROP TABLE IF EXISTS temp.${temp}`);
    yield* sql.unsafe(`CREATE TEMP TABLE ${temp} (
      id INTEGER PRIMARY KEY, key_json TEXT NOT NULL, row_json TEXT NOT NULL)`);
    yield* sql.unsafe(
      `INSERT INTO temp.${temp} (key_json, row_json)
       SELECT ${keyJson}, row_json FROM (
         SELECT row_json FROM projection_baseline_rows WHERE baseline_id = ? AND table_name = ?
         EXCEPT
         SELECT row_json FROM projection_baseline_rows WHERE baseline_id = ? AND table_name = ?)`,
      [own, table, other, table],
    );
    yield* sql.unsafe(`CREATE INDEX temp.${temp}_key ON ${temp} (key_json)`);
  }
  const countOnly = (side: string, other: string) =>
    sql
      .unsafe<{ readonly count: number }>(
        `SELECT COUNT(*) AS count FROM temp.projection_baseline_mismatch_${side} AS own
         WHERE NOT EXISTS (SELECT 1 FROM temp.projection_baseline_mismatch_${other} AS other
           WHERE other.key_json = own.key_json)`,
      )
      .pipe(Effect.map((rows) => rows[0]?.count ?? 0));
  const onlyInCandidate = yield* countOnly("candidate", "replay");
  const onlyInReplay = yield* countOnly("replay", "candidate");
  const columns = new Map<string, number>();
  let changedRows = 0;
  let after = 0;
  for (;;) {
    const page = yield* sql.unsafe<{
      readonly id: number;
      readonly candidateJson: string;
      readonly replayJson: string;
    }>(
      `SELECT candidate.id AS id, candidate.row_json AS "candidateJson",
         replay.row_json AS "replayJson"
       FROM temp.projection_baseline_mismatch_candidate AS candidate
       JOIN temp.projection_baseline_mismatch_replay AS replay
         ON replay.key_json = candidate.key_json
       WHERE candidate.id > ? ORDER BY candidate.id LIMIT ?`,
      [after, MISMATCH_PAGE_ROWS],
    );
    for (const pair of page) {
      changedRows += 1;
      after = pair.id;
      for (const column of changedColumns(pair.candidateJson, pair.replayJson)) {
        columns.set(column, (columns.get(column) ?? 0) + 1);
      }
    }
    if (page.length < MISMATCH_PAGE_ROWS) break;
  }
  for (const [side] of sides) {
    yield* sql.unsafe(`DROP TABLE temp.projection_baseline_mismatch_${side}`);
  }
  return {
    table,
    onlyInCandidate,
    onlyInReplay,
    changedRows,
    columns: Object.fromEntries([...columns].toSorted(([a], [b]) => a.localeCompare(b))),
  } satisfies BaselineTableMismatch;
});

/**
 * Compares a candidate with the current workspace projections. `candidateRows` may read the live
 * database, so this must not run inside a workspace transaction.
 */
export const describeBaselineMismatch = Effect.fn("describeBaselineMismatch")(function* (input: {
  readonly candidateId: number;
  readonly candidateRows: BaselinePayloadSource;
  readonly workspaceSql: SqlClient.SqlClient;
}) {
  const sql = input.workspaceSql;
  yield* captureBaselineRows(sql, BASELINE_SCRATCH_ID);
  const replay = yield* digestBaselinePayload(
    storedBaselinePayloadSource(sql, BASELINE_SCRATCH_ID, null),
  );
  const candidate = yield* digestBaselinePayload(input.candidateRows);
  const tables = PROJECTION_BASELINE_TABLES.filter(
    (table) => replay.tableDigests.get(table) !== candidate.tableDigests.get(table),
  );
  yield* copyBaselinePayloadRows(input.candidateRows, sql, input.candidateId, tables);
  return yield* Effect.forEach(tables, (table) => compareTable(sql, table, input.candidateId), {
    concurrency: 1,
  });
});

/** Logs one warning for a rejected candidate. A failed report is logged, never raised. */
export const logBaselineMismatch = (input: {
  readonly candidate: ProjectionBaseline;
  readonly sourceSequence: number;
  readonly candidateRows: BaselinePayloadSource;
  readonly workspaceSql: SqlClient.SqlClient;
}) =>
  describeBaselineMismatch({
    candidateId: input.candidate.baselineId,
    candidateRows: input.candidateRows,
    workspaceSql: input.workspaceSql,
  }).pipe(
    Effect.flatMap((tables) =>
      Effect.logWarning("projection baseline replay mismatch", {
        candidateId: input.candidate.baselineId,
        sequence: input.candidate.sequence,
        sourceSequence: input.sourceSequence,
        tables,
      }),
    ),
    Effect.catch((error) =>
      Effect.logWarning("projection baseline mismatch report failed", {
        candidateId: input.candidate.baselineId,
        sequence: input.candidate.sequence,
        errorTag: error._tag,
      }),
    ),
  );

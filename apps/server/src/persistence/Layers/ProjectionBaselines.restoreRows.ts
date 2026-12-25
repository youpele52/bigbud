import { Effect } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { toPersistenceDecodeCauseError, toPersistenceSqlError } from "../Errors.ts";
import {
  PROJECTION_BASELINE_TABLES,
  PROJECTION_THREADS_LIVE_ONLY_COLUMNS,
} from "../ProjectionBaselineSchema.ts";
import {
  forEachBaselinePayloadPage,
  makeBaselinePayloadHasher,
} from "../ProjectionBaselineRows.ts";
import type { BaselinePayloadSource } from "../Services/ProjectionBaselines.ts";
import { decodeBaselineRow, makeThreadOwnedRowFilter } from "./ProjectionBaselines.payload.ts";
import {
  countDistinctBaselineRestoreKeys,
  defaultExpression,
  deleteRowsMissingFromKeys,
  hasBaselineSurrogateKey,
  primaryKeyColumns,
  quoteIdentifier,
  readBaselineTableColumns,
  recordBaselineRestoreKeys,
  resetBaselineRestoreKeys,
  restoreActiveWatches,
  type ActiveWatch,
  type TableColumn,
} from "./ProjectionBaselines.restore.ts";

const decodeError = (stage: string) =>
  toPersistenceDecodeCauseError(`ProjectionBaselineRepository.restorePayload:${stage}`);

const decodePage = (table: string, rows: ReadonlyArray<{ readonly rowJson: string }>) =>
  Effect.try({
    try: () => rows.map((row) => decodeBaselineRow(table, row.rowJson)),
    catch: decodeError("decode"),
  });

const readTableColumns = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    const tableColumns = new Map<string, ReadonlyArray<TableColumn>>();
    for (const table of PROJECTION_BASELINE_TABLES) {
      tableColumns.set(table, yield* readBaselineTableColumns(sql, table));
    }
    return tableColumns;
  });

/** Bound values per statement, below SQLite's limit of 32,766. */
export const MAX_INSERT_VALUES = 16_000;

/**
 * Upserts one page of rows in order, with as few statements as the bound-value limit allows. The
 * database runs on a worker thread, so a statement per row costs a round trip per row.
 */
const insertRows = Effect.fn("insertBaselineRows")(function* (
  sql: SqlClient.SqlClient,
  table: string,
  schemaColumns: ReadonlyArray<TableColumn>,
  rows: ReadonlyArray<Record<string, unknown>>,
) {
  const columns = schemaColumns.map((column) => column.name);
  const allowedColumns = new Set(columns);
  const liveOnly: ReadonlyArray<string> =
    table === "projection_threads" ? PROJECTION_THREADS_LIVE_ONLY_COLUMNS : [];
  // An existing row keeps its live-only values; a recreated row gets the stored ones.
  const updates = schemaColumns
    .filter((column) => column.primaryKeyPosition === 0 && !liveOnly.includes(column.name))
    .map((column) => `${quoteIdentifier(column.name)} = excluded.${quoteIdentifier(column.name)}`)
    .join(", ");
  // A surrogate-key table was emptied first: a conflict is a duplicate row and must fail.
  const onConflict = hasBaselineSurrogateKey(table)
    ? ""
    : updates.length > 0
      ? ` ON CONFLICT DO UPDATE SET ${updates}`
      : " ON CONFLICT DO NOTHING";
  let tuples: Array<string> = [];
  let values: Array<unknown> = [];
  const flush = Effect.suspend(() => {
    if (tuples.length === 0) return Effect.void;
    const statement =
      `INSERT INTO ${table} (${columns.map(quoteIdentifier).join(", ")}) ` +
      `VALUES ${tuples.join(", ")}${onConflict}`;
    const params = values;
    tuples = [];
    values = [];
    // Uncached: a cached statement would keep its bound values, up to a page of message text.
    return Effect.asVoid(sql.unsafe(statement, params).unprepared);
  });
  for (const row of rows) {
    if (columns.length === 0 || Object.keys(row).some((column) => !allowedColumns.has(column))) {
      return yield* decodeError("columns")(new Error(`invalid columns for ${table}`));
    }
    if (values.length + columns.length > MAX_INSERT_VALUES) yield* flush;
    // An older baseline can lack a column: its default is written into the statement instead.
    tuples.push(
      `(${schemaColumns
        .map((column) => {
          if (!Object.hasOwn(row, column.name)) return defaultExpression(column);
          values.push(row[column.name]);
          return "?";
        })
        .join(", ")})`,
    );
  }
  yield* flush;
});

/**
 * Restores a baseline from `source` with only one page of rows in memory at a time.
 *
 * Pass 1 hashes every row, validates thread ownership and records primary keys in a temp
 * table. A hash mismatch, malformed row or duplicate key fails here, before anything is
 * deleted. Pass 2 deletes rows that are not in the baseline and upserts the baseline rows.
 * Tables whose surrogate key baselines leave out (`projection_turns`) are emptied and
 * re-inserted instead, with SQLite assigning the key; a duplicate there fails the insert.
 * Everything runs in one transaction, so any failure leaves the projections untouched.
 */
export const restoreBaselinePayload = (
  sql: SqlClient.SqlClient,
  source: BaselinePayloadSource,
  sequence: number,
  requiredProjectors: ReadonlyArray<string>,
) =>
  sql
    .withTransaction(
      Effect.gen(function* () {
        const activeWatches = yield* sql<ActiveWatch>`
          SELECT watch_id AS "watchId", watcher_thread_id AS "watcherThreadId",
            watched_thread_id AS "watchedThreadId", watched_thread_title AS "watchedThreadTitle",
            source_message_id AS "sourceMessageId", status, created_at AS "createdAt",
            triggered_at AS "triggeredAt"
          FROM projection_thread_watches
          WHERE status = 'active'
        `;
        const tableColumns = yield* readTableColumns(sql);
        const hasher = makeBaselinePayloadHasher();
        const filter = makeThreadOwnedRowFilter();
        yield* resetBaselineRestoreKeys(sql);

        for (const table of PROJECTION_BASELINE_TABLES) {
          // No key to record when baselines leave the primary key out: the table is replaced.
          const primaryKey = hasBaselineSurrogateKey(table)
            ? null
            : primaryKeyColumns(tableColumns.get(table)!);
          let keyCount = 0;
          hasher.beginTable(table);
          yield* forEachBaselinePayloadPage(source, table, (rows) =>
            Effect.gen(function* () {
              rows.forEach((row) => hasher.row(row.rowJson));
              const decoded = yield* decodePage(table, rows);
              const keys = yield* Effect.try({
                try: () =>
                  decoded
                    .filter((row) => filter.accept(table, row))
                    .filter(
                      (row) =>
                        primaryKey !== null &&
                        primaryKey.every((column) => Object.hasOwn(row, column.name)),
                    )
                    .map((row) => primaryKey!.map((column) => row[column.name])),
                catch: decodeError("decode"),
              });
              keyCount += keys.length;
              yield* recordBaselineRestoreKeys(sql, table, keys);
            }),
          );
          hasher.endTable();
          if ((yield* countDistinctBaselineRestoreKeys(sql, table)) !== keyCount) {
            return yield* decodeError("duplicate")(
              new Error(`duplicate primary key in baseline ${table}`),
            );
          }
        }
        const digest = hasher.digest();
        if (source.payloadHash !== null && digest !== source.payloadHash) {
          return yield* decodeError("hash")(new Error("projection baseline payload hash mismatch"));
        }
        const sanitization = filter.sanitization();
        if (sanitization.length > 0) {
          yield* Effect.logWarning("legacy projection baseline rows sanitized", {
            tables: sanitization,
          });
        }

        for (const table of PROJECTION_BASELINE_TABLES.toReversed()) {
          const deletion = yield* Effect.try({
            try: () => deleteRowsMissingFromKeys(table, tableColumns.get(table)!),
            catch: decodeError("columns"),
          });
          yield* sql.unsafe(deletion.statement, deletion.params);
        }
        for (const table of PROJECTION_BASELINE_TABLES) {
          const schemaColumns = tableColumns.get(table)!;
          yield* forEachBaselinePayloadPage(source, table, (rows) =>
            Effect.gen(function* () {
              const kept: Array<Record<string, unknown>> = [];
              for (const payloadRow of yield* decodePage(table, rows)) {
                if (!filter.keeps(table, payloadRow)) continue;
                kept.push(
                  table === "projection_threads" &&
                    payloadRow.parent_thread_id !== null &&
                    !filter.restoredThreadIds.has(payloadRow.parent_thread_id as string)
                    ? Object.assign({}, payloadRow, {
                        parent_thread_id: null,
                        parent_thread_title: null,
                        parent_thread_project_id: null,
                      })
                    : payloadRow,
                );
              }
              yield* insertRows(sql, table, schemaColumns, kept);
            }),
          );
        }
        yield* resetBaselineRestoreKeys(sql);

        yield* sql`
          UPDATE projection_threads
          SET parent_thread_id = NULL, parent_thread_title = NULL, parent_thread_project_id = NULL
          WHERE parent_thread_id IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM projection_threads AS parent
              WHERE parent.thread_id = projection_threads.parent_thread_id
            )
        `;
        yield* sql`UPDATE projection_organization_age_backfill SET after_thread_id = '',
          thread_id = NULL, revision = 0, event_cursor = 0, observed_revision = 0,
          anchor = NULL, last_changed_at = NULL, invalid = 0 WHERE singleton = 1`;
        yield* sql`DELETE FROM projection_state`;
        yield* sql`UPDATE projection_usage_backfill_state
          SET last_activity_id = '', completed = 0`;
        yield* sql`UPDATE projection_usage_estimate_backfill_state
          SET last_message_id = '', completed = 0`;
        const updatedAt = new Date().toISOString();
        for (const projector of requiredProjectors) {
          yield* sql`
            INSERT INTO projection_state (projector, last_applied_sequence, updated_at)
            VALUES (${projector}, ${sequence}, ${updatedAt})
          `;
        }
        yield* restoreActiveWatches(sql, activeWatches);
      }),
    )
    .pipe(
      Effect.mapError((error) =>
        error._tag === "PersistenceDecodeError"
          ? error
          : toPersistenceSqlError("ProjectionBaselineRepository.restorePayload")(error),
      ),
    );

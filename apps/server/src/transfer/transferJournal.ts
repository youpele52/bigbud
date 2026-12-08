import { Data } from "effect";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { TransferSnapshot as TransferSnapshotSchema } from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";

export type TransferKind = "agent" | "directSsh" | "browserUpload" | "browserDownload";
export type TransferDirection = "upload" | "download";

export interface TransferExecutionRow {
  readonly transferId: string;
  readonly direction: TransferDirection;
  readonly kind: TransferKind;
  readonly state: TransferSnapshot["state"];
  readonly sourceTargetId: string | null;
  readonly sourceRoot: string | null;
  readonly sourcePaths: ReadonlyArray<string>;
  readonly destinationTargetId: string | null;
  readonly destinationRoot: string | null;
  readonly destinationRelative: string | null;
  readonly placement: "tree" | "terminalStaging";
  readonly expiresAt: string;
}

export interface NewTransferJob {
  readonly transferId: string;
  readonly direction: TransferDirection;
  readonly kind: TransferKind;
  readonly sourceTargetId: string | null;
  readonly sourceRoot: string | null;
  readonly sourcePaths: ReadonlyArray<string>;
  readonly destinationTargetId: string | null;
  readonly destinationRoot: string | null;
  readonly destinationRelative: string | null;
  readonly placement: "tree" | "terminalStaging";
  readonly createdAt: string;
  readonly expiresAt: string;
}

export class TransferJournalError extends Data.TaggedError("TransferJournalError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

interface TransferSnapshotRow {
  readonly transferId: string;
  readonly state: string;
  readonly updatedAt: string;
  readonly reason: string | null;
  readonly bytesDone: number;
  readonly bytesTotal: number;
  readonly filesDone: number;
  readonly filesTotal: number;
  readonly savedByDelta: number;
  readonly warningsJson: string;
  readonly publishedJson: string;
  readonly activeFilesJson: string;
}

const toSnapshot = (row: TransferSnapshotRow): TransferSnapshot =>
  Schema.decodeUnknownSync(TransferSnapshotSchema)({
    transferId: row.transferId,
    state: row.state,
    ...(row.state === "done" || row.state === "doneWithWarnings"
      ? { completedAt: row.updatedAt }
      : {}),
    ...(row.reason === null ? {} : { reason: row.reason }),
    bytesDone: row.bytesDone,
    bytesTotal: row.bytesTotal,
    filesDone: row.filesDone,
    filesTotal: row.filesTotal,
    savedByDelta: row.savedByDelta,
    warnings: JSON.parse(row.warningsJson),
    published: JSON.parse(row.publishedJson),
    activeFiles: JSON.parse(row.activeFilesJson ?? "[]"),
  });

export function createTransferJob(
  sql: SqlClient.SqlClient,
  job: NewTransferJob,
): Effect.Effect<void, TransferJournalError> {
  const now = job.createdAt;
  return sql`
    INSERT INTO transfer_jobs (
      transfer_id, direction, kind, source_target_id, source_root, source_paths_json,
      destination_target_id, destination_root, destination_relative, placement, state,
      reason, bytes_total, bytes_done, files_total, files_done, saved_by_delta, warnings_json,
      published_json, created_at, updated_at, expires_at
    ) VALUES (
      ${job.transferId}, ${job.direction}, ${job.kind}, ${job.sourceTargetId}, ${job.sourceRoot},
      ${JSON.stringify(job.sourcePaths)}, ${job.destinationTargetId}, ${job.destinationRoot},
      ${job.destinationRelative}, ${job.placement}, 'queued', NULL, 0, 0, 0, 0, 0, '[]', '[]',
      ${job.createdAt}, ${now}, ${job.expiresAt}
    )
  `.pipe(
    Effect.asVoid,
    Effect.mapError(
      (cause) => new TransferJournalError({ message: "Could not create transfer job.", cause }),
    ),
  );
}

export function updateTransferSnapshot(
  sql: SqlClient.SqlClient,
  snapshot: TransferSnapshot,
  updatedAt: string,
): Effect.Effect<void, TransferJournalError> {
  return sql`
    UPDATE transfer_jobs SET
      state = ${snapshot.state},
      reason = ${snapshot.reason ?? null},
      bytes_done = ${snapshot.bytesDone},
      bytes_total = ${snapshot.bytesTotal},
      files_done = ${snapshot.filesDone},
      files_total = ${snapshot.filesTotal},
      saved_by_delta = ${snapshot.savedByDelta},
      warnings_json = ${JSON.stringify(snapshot.warnings)},
      published_json = ${JSON.stringify(snapshot.published)},
      active_files_json = ${JSON.stringify(snapshot.activeFiles ?? [])},
      updated_at = CASE
        WHEN state IN ('done', 'doneWithWarnings') THEN updated_at
        ELSE ${updatedAt}
      END
    WHERE transfer_id = ${snapshot.transferId}
  `.pipe(
    Effect.asVoid,
    Effect.mapError(
      (cause) => new TransferJournalError({ message: "Could not update transfer job.", cause }),
    ),
  );
}

export function listTransferSnapshots(
  sql: SqlClient.SqlClient,
  includeHidden = true,
): Effect.Effect<ReadonlyArray<TransferSnapshot>, TransferJournalError> {
  const historyFilter = includeHidden
    ? ""
    : `WHERE NOT EXISTS (
        SELECT 1 FROM transfer_history_hidden hidden
        WHERE hidden.transfer_id = transfer_jobs.transfer_id
      )`;
  return sql
    .unsafe<TransferSnapshotRow>(`
    SELECT transfer_id AS transferId, state, updated_at AS updatedAt, reason,
      bytes_done AS bytesDone, bytes_total AS bytesTotal,
      files_done AS filesDone, files_total AS filesTotal,
      saved_by_delta AS savedByDelta, warnings_json AS warningsJson,
      published_json AS publishedJson, active_files_json AS activeFilesJson
    FROM transfer_jobs ${historyFilter}
    ORDER BY created_at, transfer_id
  `)
    .pipe(
      Effect.flatMap((rows) =>
        Effect.try({
          try: () => rows.map(toSnapshot),
          catch: (cause) =>
            new TransferJournalError({
              message: "Stored transfer job has invalid snapshot data.",
              cause,
            }),
        }),
      ),
      Effect.mapError((cause) =>
        cause instanceof TransferJournalError
          ? cause
          : new TransferJournalError({ message: "Could not list transfer jobs.", cause }),
      ),
    );
}

export function listTransferExecutionRows(
  sql: SqlClient.SqlClient,
): Effect.Effect<ReadonlyArray<TransferExecutionRow>, TransferJournalError> {
  return sql<{
    transferId: string;
    direction: TransferDirection;
    kind: TransferKind;
    state: TransferSnapshot["state"];
    sourceTargetId: string | null;
    sourceRoot: string | null;
    sourcePathsJson: string;
    destinationTargetId: string | null;
    destinationRoot: string | null;
    destinationRelative: string | null;
    placement: "tree" | "terminalStaging";
    expiresAt: string;
  }>`
    SELECT transfer_id AS transferId, direction, kind, state,
      source_target_id AS sourceTargetId, source_root AS sourceRoot,
      source_paths_json AS sourcePathsJson, destination_target_id AS destinationTargetId,
      destination_root AS destinationRoot, destination_relative AS destinationRelative,
      placement, expires_at AS expiresAt
    FROM transfer_jobs ORDER BY created_at, transfer_id
  `.pipe(
    Effect.flatMap((rows) =>
      Effect.try({
        try: () =>
          rows.map(({ sourcePathsJson, ...row }) => ({
            ...row,
            sourcePaths: JSON.parse(sourcePathsJson) as ReadonlyArray<string>,
          })),
        catch: (cause) =>
          new TransferJournalError({
            message: "Stored transfer execution data is invalid.",
            cause,
          }),
      }),
    ),
    Effect.mapError((cause) =>
      cause instanceof TransferJournalError
        ? cause
        : new TransferJournalError({ message: "Could not read transfer execution rows.", cause }),
    ),
  );
}

export function getTransferPublicationRow(
  sql: SqlClient.SqlClient,
  transferId: string,
): Effect.Effect<
  { readonly snapshot: TransferSnapshot; readonly execution: TransferExecutionRow } | undefined,
  TransferJournalError
> {
  return sql<{
    transferId: string;
    direction: TransferDirection;
    kind: TransferKind;
    state: string;
    sourceTargetId: string | null;
    sourceRoot: string | null;
    sourcePathsJson: string;
    destinationTargetId: string | null;
    destinationRoot: string | null;
    destinationRelative: string | null;
    placement: "tree" | "terminalStaging";
    expiresAt: string;
    reason: string | null;
    bytesDone: number;
    bytesTotal: number;
    filesDone: number;
    filesTotal: number;
    savedByDelta: number;
    warningsJson: string;
    publishedJson: string;
    activeFilesJson: string;
    updatedAt: string;
  }>`
    SELECT transfer_id AS transferId, direction, kind, state, updated_at AS updatedAt,
      source_target_id AS sourceTargetId, source_root AS sourceRoot,
      source_paths_json AS sourcePathsJson, destination_target_id AS destinationTargetId,
      destination_root AS destinationRoot, destination_relative AS destinationRelative,
      placement, expires_at AS expiresAt, reason, bytes_done AS bytesDone,
      bytes_total AS bytesTotal, files_done AS filesDone, files_total AS filesTotal,
      saved_by_delta AS savedByDelta, warnings_json AS warningsJson,
      published_json AS publishedJson, active_files_json AS activeFilesJson
    FROM transfer_jobs WHERE transfer_id = ${transferId} LIMIT 1
  `.pipe(
    Effect.flatMap((rows) =>
      Effect.try({
        try: () => {
          const row = rows[0];
          if (!row) return undefined;
          const snapshot = toSnapshot(row);
          const execution: TransferExecutionRow = {
            transferId: row.transferId,
            direction: row.direction,
            kind: row.kind,
            state: snapshot.state,
            sourceTargetId: row.sourceTargetId,
            sourceRoot: row.sourceRoot,
            sourcePaths: JSON.parse(row.sourcePathsJson) as ReadonlyArray<string>,
            destinationTargetId: row.destinationTargetId,
            destinationRoot: row.destinationRoot,
            destinationRelative: row.destinationRelative,
            placement: row.placement,
            expiresAt: row.expiresAt,
          };
          return { snapshot, execution };
        },
        catch: (cause) =>
          new TransferJournalError({
            message: "Stored transfer publication row is invalid.",
            cause,
          }),
      }),
    ),
    Effect.mapError((cause) =>
      cause instanceof TransferJournalError
        ? cause
        : new TransferJournalError({ message: "Could not read transfer publication row.", cause }),
    ),
  );
}

export function removeTransferCleanup(
  sql: SqlClient.SqlClient,
  targetId: string,
  transferId: string,
): Effect.Effect<void, TransferJournalError> {
  return sql`DELETE FROM transfer_cleanup WHERE target_id = ${targetId} AND transfer_id = ${transferId}`.pipe(
    Effect.asVoid,
    Effect.mapError(
      (cause) =>
        new TransferJournalError({ message: "Could not clear transfer cleanup row.", cause }),
    ),
  );
}

export function enqueueTransferCleanup(
  sql: SqlClient.SqlClient,
  targetId: string,
  transferId: string,
  queuedAt: string,
): Effect.Effect<void, TransferJournalError> {
  return sql`
    INSERT INTO transfer_cleanup (target_id, transfer_id, queued_at)
    VALUES (${targetId}, ${transferId}, ${queuedAt})
    ON CONFLICT (target_id, transfer_id) DO UPDATE SET queued_at = excluded.queued_at
  `.pipe(
    Effect.asVoid,
    Effect.mapError(
      (cause) => new TransferJournalError({ message: "Could not queue transfer cleanup.", cause }),
    ),
  );
}

export function listTransferCleanup(
  sql: SqlClient.SqlClient,
  targetId: string,
): Effect.Effect<ReadonlyArray<string>, TransferJournalError> {
  return sql<{ transferId: string }>`
    SELECT transfer_id AS transferId FROM transfer_cleanup
    WHERE target_id = ${targetId} ORDER BY queued_at, transfer_id
  `.pipe(
    Effect.map((rows) => rows.map((row) => row.transferId)),
    Effect.mapError(
      (cause) =>
        new TransferJournalError({ message: "Could not read transfer cleanup queue.", cause }),
    ),
  );
}

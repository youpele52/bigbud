import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { TransferJournalError } from "./transferJournal.ts";

export interface DirectSshUploadCheckpoint {
  readonly entryIndex: number;
  readonly stagePath: string;
  readonly uploadId: string;
  readonly sourceSize: number;
  readonly sourceSha256: string;
  readonly phase: "claiming" | "uploading";
}

interface DirectSshUploadCheckpointRow {
  readonly entryIndex: number;
  readonly stagePath: string;
  readonly uploadId: string;
  readonly sourceSize: number;
  readonly sourceSha256: string;
  readonly phase: "claiming" | "uploading";
}

// Migration 189 requires a 32-character ID even before the owner assigns one.
const CLAIMING_UPLOAD_ID_STORAGE_SENTINEL = "0".repeat(32);

function fromRow(row: DirectSshUploadCheckpointRow | undefined) {
  if (!row) return undefined;
  return {
    ...row,
    uploadId: row.phase === "claiming" ? "" : row.uploadId,
  };
}

export function loadDirectSshUploadCheckpoint(
  sql: SqlClient.SqlClient,
  transferId: string,
  entryIndex: number,
): Effect.Effect<DirectSshUploadCheckpoint | undefined, TransferJournalError> {
  return sql<DirectSshUploadCheckpointRow>`
    SELECT entry_index AS entryIndex, stage_path AS stagePath, upload_id AS uploadId,
      source_size AS sourceSize, source_sha256 AS sourceSha256, phase
    FROM direct_ssh_upload_resume
    WHERE transfer_id = ${transferId} AND entry_index = ${entryIndex}
    LIMIT 1
  `.pipe(
    Effect.map((rows) => fromRow(rows[0])),
    Effect.mapError(
      (cause) =>
        new TransferJournalError({
          message: "Could not load Direct SSH upload resume state.",
          cause,
        }),
    ),
  );
}

export function listDirectSshUploadCheckpoints(
  sql: SqlClient.SqlClient,
  transferId: string,
): Effect.Effect<ReadonlyArray<DirectSshUploadCheckpoint>, TransferJournalError> {
  return sql<DirectSshUploadCheckpointRow>`
    SELECT entry_index AS entryIndex, stage_path AS stagePath, upload_id AS uploadId,
      source_size AS sourceSize, source_sha256 AS sourceSha256, phase
    FROM direct_ssh_upload_resume
    WHERE transfer_id = ${transferId}
    ORDER BY entry_index
  `.pipe(
    Effect.map((rows) => rows.map((row) => fromRow(row)!)),
    Effect.mapError(
      (cause) =>
        new TransferJournalError({
          message: "Could not list Direct SSH upload resume state.",
          cause,
        }),
    ),
  );
}

export function saveDirectSshUploadCheckpoint(
  sql: SqlClient.SqlClient,
  transferId: string,
  checkpoint: DirectSshUploadCheckpoint,
  updatedAt: string,
): Effect.Effect<void, TransferJournalError> {
  return sql`
    INSERT INTO direct_ssh_upload_resume (
      transfer_id, entry_index, stage_path, upload_id, source_size, source_sha256, phase, updated_at
    ) VALUES (
      ${transferId}, ${checkpoint.entryIndex}, ${checkpoint.stagePath},
      ${checkpoint.phase === "claiming" ? CLAIMING_UPLOAD_ID_STORAGE_SENTINEL : checkpoint.uploadId},
      ${checkpoint.sourceSize}, ${checkpoint.sourceSha256}, ${checkpoint.phase}, ${updatedAt}
    )
    ON CONFLICT (transfer_id, entry_index) DO UPDATE SET
      stage_path = excluded.stage_path,
      upload_id = excluded.upload_id,
      source_size = excluded.source_size,
      source_sha256 = excluded.source_sha256,
      phase = excluded.phase,
      updated_at = excluded.updated_at
  `.pipe(
    Effect.asVoid,
    Effect.mapError(
      (cause) =>
        new TransferJournalError({
          message: "Could not save Direct SSH upload resume state.",
          cause,
        }),
    ),
  );
}

export function clearDirectSshUploadCheckpoint(
  sql: SqlClient.SqlClient,
  transferId: string,
  entryIndex: number,
): Effect.Effect<void, TransferJournalError> {
  return sql`
    DELETE FROM direct_ssh_upload_resume
    WHERE transfer_id = ${transferId} AND entry_index = ${entryIndex}
  `.pipe(
    Effect.asVoid,
    Effect.mapError(
      (cause) =>
        new TransferJournalError({
          message: "Could not clear Direct SSH upload resume state.",
          cause,
        }),
    ),
  );
}

export function clearTransferDirectSshUploadCheckpoints(
  sql: SqlClient.SqlClient,
  transferId: string,
): Effect.Effect<void, TransferJournalError> {
  return sql`
    DELETE FROM direct_ssh_upload_resume WHERE transfer_id = ${transferId}
  `.pipe(
    Effect.asVoid,
    Effect.mapError(
      (cause) =>
        new TransferJournalError({
          message: "Could not clear transfer Direct SSH resume state.",
          cause,
        }),
    ),
  );
}

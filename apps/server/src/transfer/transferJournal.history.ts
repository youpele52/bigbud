import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import { TransferJournalError } from "./transferJournal.ts";

const terminalStates = ["done", "doneWithWarnings", "failed", "cancelled", "expired"] as const;

export function hideCompletedTransferHistory(
  sql: SqlClient.SqlClient,
  hiddenAt: string,
): Effect.Effect<ReadonlyArray<string>, TransferJournalError> {
  return sql
    .withTransaction(
      sql<{ transferId: string }>`
      INSERT INTO transfer_history_hidden (transfer_id, hidden_at)
      SELECT transfer_id, ${hiddenAt} FROM transfer_jobs
      WHERE state IN (${terminalStates[0]}, ${terminalStates[1]}, ${terminalStates[2]},
        ${terminalStates[3]}, ${terminalStates[4]})
      ON CONFLICT (transfer_id) DO NOTHING
      RETURNING transfer_id AS transferId
    `,
    )
    .pipe(
      Effect.map((rows) => rows.map(({ transferId }) => transferId)),
      Effect.mapError(
        (cause) =>
          new TransferJournalError({ message: "Could not clear transfer history.", cause }),
      ),
    );
}

export function listHiddenTransferHistory(
  sql: SqlClient.SqlClient,
): Effect.Effect<ReadonlyArray<string>, TransferJournalError> {
  return sql<{ transferId: string }>`
    SELECT transfer_id AS transferId FROM transfer_history_hidden
  `.pipe(
    Effect.map((rows) => rows.map(({ transferId }) => transferId)),
    Effect.mapError(
      (cause) =>
        new TransferJournalError({ message: "Could not read hidden transfer history.", cause }),
    ),
  );
}

export function makeHistoryClearer(input: {
  readonly sql: SqlClient.SqlClient;
  readonly ensureRecovered: () => Effect.Effect<void, TransferJournalError>;
  readonly hiddenIds: Set<string>;
  readonly now: () => string;
  readonly listSnapshots: () => Effect.Effect<
    ReadonlyArray<TransferSnapshot>,
    TransferJournalError
  >;
  readonly expose: (snapshot: TransferSnapshot) => TransferSnapshot;
  readonly subscribers: Map<string, Set<(snapshot: TransferSnapshot) => void>>;
  readonly allSubscribers: Set<(snapshot: TransferSnapshot) => void>;
}) {
  return () =>
    input.ensureRecovered().pipe(
      Effect.flatMap(() => hideCompletedTransferHistory(input.sql, input.now())),
      Effect.tap((ids) =>
        Effect.gen(function* () {
          for (const id of ids) input.hiddenIds.add(id);
          const snapshots = new Map(
            (yield* input.listSnapshots()).map((snapshot) => [snapshot.transferId, snapshot]),
          );
          for (const id of ids) {
            const snapshot = snapshots.get(id);
            if (!snapshot) continue;
            const hidden = { ...input.expose(snapshot), historyHidden: true };
            for (const listener of [...(input.subscribers.get(id) ?? []), ...input.allSubscribers])
              notifyHistoryHidden(listener, hidden);
          }
        }),
      ),
    );
}

function notifyHistoryHidden(
  listener: (snapshot: TransferSnapshot) => void,
  snapshot: TransferSnapshot,
) {
  try {
    listener(snapshot);
  } catch {
    // A faulty observer must not interfere with clearing transfer history.
  }
}

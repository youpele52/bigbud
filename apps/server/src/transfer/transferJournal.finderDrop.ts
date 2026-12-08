import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { dirname } from "node:path";
import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import {
  TransferJournalError,
  getTransferPublicationRow,
  updateTransferSnapshot,
} from "./transferJournal.ts";

export function updateFinderDelivery(
  sql: SqlClient.SqlClient,
  input: {
    readonly transferId: string;
    readonly publishedPath: string;
    readonly destinationPath: string;
  },
  updatedAt: string,
): Effect.Effect<TransferSnapshot, TransferJournalError> {
  return sql
    .withTransaction(
      Effect.gen(function* () {
        const publication = yield* getTransferPublicationRow(sql, input.transferId);
        if (!publication) {
          return yield* new TransferJournalError({ message: "Finder transfer does not exist." });
        }
        const { snapshot, execution } = publication;
        if (
          execution.direction !== "download" ||
          !(execution.kind === "directSsh" || execution.kind === "agent") ||
          !execution.destinationRoot ||
          execution.destinationTargetId !== null ||
          (snapshot.state !== "done" && snapshot.state !== "doneWithWarnings")
        ) {
          return yield* new TransferJournalError({ message: "Finder transfer is not complete." });
        }
        const original = snapshot.published.find(
          (item) => item.destinationPath === input.publishedPath,
        );
        if (!original) {
          if (
            snapshot.published.some((item) => item.destinationPath === input.destinationPath) &&
            execution.destinationRoot === dirname(input.destinationPath) &&
            execution.destinationRelative === "."
          )
            return snapshot;
          return yield* new TransferJournalError({
            message: "Finder stage publication was not found.",
          });
        }
        const published = [...snapshot.published];
        const originalIndex = published.indexOf(original);
        published[originalIndex] = { ...original, destinationPath: input.destinationPath };
        const updated = { ...snapshot, published };
        yield* updateTransferSnapshot(sql, updated, updatedAt);
        yield* sql`
        UPDATE transfer_jobs SET destination_root = ${dirname(input.destinationPath)},
          destination_relative = '.' WHERE transfer_id = ${input.transferId}
      `;
        return updated;
      }),
    )
    .pipe(
      Effect.mapError((cause) =>
        cause instanceof TransferJournalError
          ? cause
          : new TransferJournalError({ message: "Could not record Finder delivery.", cause }),
      ),
    );
}

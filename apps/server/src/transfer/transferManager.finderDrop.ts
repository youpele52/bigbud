import { Effect } from "effect";
import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import { updateFinderDelivery } from "./transferJournal.finderDrop.ts";
import type { TransferManagerShape } from "./TransferManager.ts";
import { TransferJournalError } from "./transferJournal.ts";
import type { TransferProgressTracker } from "./transferProgress.ts";

export function makeFinderDeliveryRecorder(input: {
  readonly sql: Parameters<typeof updateFinderDelivery>[0];
  readonly ensureRecovered: () => Effect.Effect<void, TransferJournalError>;
  readonly now: () => string;
  readonly progress: Map<string, TransferProgressTracker>;
  readonly notify: (snapshot: TransferSnapshot) => void;
  readonly expose: (snapshot: TransferSnapshot) => TransferSnapshot;
}): TransferManagerShape["recordFinderDelivery"] {
  return (finderInput) =>
    input.ensureRecovered().pipe(
      Effect.flatMap(() => updateFinderDelivery(input.sql, finderInput, input.now())),
      Effect.tap((updated) =>
        Effect.sync(() => {
          input.progress.get(finderInput.transferId)?.replace(updated);
          input.notify(updated);
        }),
      ),
      Effect.map(input.expose),
    );
}

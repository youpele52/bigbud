import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";

export function makeTransferNotifier(input: {
  readonly hiddenIds: Set<string>;
  readonly expose: (snapshot: TransferSnapshot) => TransferSnapshot;
  readonly subscribers: Map<string, Set<(snapshot: TransferSnapshot) => void>>;
  readonly allSubscribers: Set<(snapshot: TransferSnapshot) => void>;
}) {
  return (snapshot: TransferSnapshot) => {
    if (input.hiddenIds.has(snapshot.transferId)) return;
    const exposed = input.expose(snapshot);
    for (const listener of [
      ...(input.subscribers.get(snapshot.transferId) ?? []),
      ...input.allSubscribers,
    ]) {
      try {
        listener(exposed);
      } catch {
        // A slow or faulty observer must not interfere with a transfer.
      }
    }
  };
}

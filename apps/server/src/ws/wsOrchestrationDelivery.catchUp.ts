import type { OrchestrationDeliveryStreamItem } from "@bigbud/contracts/orchestration/orchestration.delivery.ts";
import type { OrchestrationReplayEventsResult } from "@bigbud/contracts/orchestration/orchestration.rpc.ts";

type ReadReplay = (
  fromSequenceExclusive: number,
  limit?: number,
) => Promise<OrchestrationReplayEventsResult>;

/**
 * Records the highest sequence a delivery session read from replay and stamps it on the
 * `live` lifecycle, so the client can show "catching up" until it has applied that far.
 *
 * Every route reads replay before it emits `live`, so the stamp is complete when `live` is
 * taken. The value is the last replayed event, never the store's `latestSequence`: a purged
 * tail would otherwise leave a target no delivered event can reach. Observation only; it never
 * changes which events are read or delivered.
 */
export function makeDeliveryCatchUpTracker() {
  let replayThroughSequence = 0;
  return {
    observeReplay(readReplay: ReadReplay): ReadReplay {
      return async (fromSequenceExclusive, limit) => {
        const page = await readReplay(fromSequenceExclusive, limit);
        const last = page.events.at(-1)?.sequence;
        if (last !== undefined && last > replayThroughSequence) replayThroughSequence = last;
        return page;
      };
    },
    stamp(item: OrchestrationDeliveryStreamItem): OrchestrationDeliveryStreamItem {
      if (
        item.type !== "lifecycle" ||
        item.state !== "live" ||
        replayThroughSequence <= item.acknowledgedSequence
      ) {
        return item;
      }
      return { ...item, replayThroughSequence };
    },
  };
}

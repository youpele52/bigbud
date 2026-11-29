import type { OrchestrationDeliveryStreamItem } from "@bigbud/contracts";

import type { OrchestrationDeliveryCatchUp } from "./orchestrationDeliveryState";

/**
 * Derives "catching up" from the server's `live` stamp and this window's applied cursor.
 * A `live` lifecycle starts it when its replay target is ahead of the cursor and ends any
 * earlier one otherwise; acknowledged progress and resubscription end it. It never delays
 * or reorders delivery.
 */
export function createDeliveryCatchUp(
  publish: (catchUp: OrchestrationDeliveryCatchUp | null) => void,
) {
  let current: OrchestrationDeliveryCatchUp | null = null;
  const set = (next: OrchestrationDeliveryCatchUp | null) => {
    if (current === next) return;
    current = next;
    publish(next);
  };
  return {
    observe(item: OrchestrationDeliveryStreamItem, appliedSequence: number): void {
      if (item.type !== "lifecycle" || item.state !== "live") return;
      const target = item.replayThroughSequence;
      set(
        target !== undefined && target > appliedSequence
          ? { fromSequence: appliedSequence, targetSequence: target }
          : null,
      );
    },
    progress(appliedSequence: number): void {
      if (current && appliedSequence >= current.targetSequence) set(null);
    },
    clear(): void {
      set(null);
    },
  };
}

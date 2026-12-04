import { describe, expect, it } from "vitest";
import type { OrchestrationDeliveryLifecycle } from "@bigbud/contracts/orchestration/orchestration.delivery.ts";
import type { OrchestrationEvent } from "@bigbud/contracts/orchestration/orchestration.events.ts";

import { makeDeliveryCatchUpTracker } from "./wsOrchestrationDelivery.catchUp.ts";

function page(sequences: ReadonlyArray<number>, latestSequence: number) {
  return {
    requestedFromSequenceExclusive: 0,
    retainedFromSequenceExclusive: 0,
    earliestAvailableSequence: 1,
    latestSequence,
    availability: "available" as const,
    complete: true,
    events: sequences.map((sequence) => ({ sequence }) as OrchestrationEvent),
  };
}

function lifecycle(
  state: OrchestrationDeliveryLifecycle["state"],
  acknowledgedSequence: number,
): OrchestrationDeliveryLifecycle {
  return {
    type: "lifecycle",
    route: "direct-unmanaged",
    consumerId: "consumer-catch-up",
    consumerGeneration: 1,
    state,
    acknowledgedSequence,
    restartAttempt: 0,
  };
}

describe("makeDeliveryCatchUpTracker", () => {
  it("stamps live with the last replayed event, not the store's latest sequence", async () => {
    const tracker = makeDeliveryCatchUpTracker();
    const readReplay = tracker.observeReplay(async () => page([4, 5, 6], 9));

    await readReplay(3, 1_000);

    expect(tracker.stamp(lifecycle("live", 3))).toMatchObject({ replayThroughSequence: 6 });
    expect(tracker.stamp(lifecycle("connecting", 3))).not.toHaveProperty("replayThroughSequence");
  });

  it("leaves live untouched when replay is empty or already acknowledged", async () => {
    const tracker = makeDeliveryCatchUpTracker();
    const empty = tracker.observeReplay(async () => page([], 3));
    await empty(3);
    expect(tracker.stamp(lifecycle("live", 3))).not.toHaveProperty("replayThroughSequence");

    const replayed = tracker.observeReplay(async () => page([4, 5], 5));
    await replayed(3);
    // A baseline acknowledged past everything replay read leaves nothing to catch up on.
    expect(tracker.stamp(lifecycle("live", 5))).not.toHaveProperty("replayThroughSequence");
  });
});

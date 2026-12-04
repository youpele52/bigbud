import { describe, expect, it, vi } from "vitest";

import { createDeliveryCatchUp } from "./wsNativeApi.delivery.catchUp";

function live(acknowledgedSequence: number, replayThroughSequence?: number) {
  return {
    type: "lifecycle" as const,
    route: "supervisor" as const,
    consumerId: "consumer-catch-up",
    consumerGeneration: 2,
    state: "live" as const,
    acknowledgedSequence,
    restartAttempt: 0,
    ...(replayThroughSequence === undefined ? {} : { replayThroughSequence }),
  };
}

describe("createDeliveryCatchUp", () => {
  it("publishes once on start and once when progress reaches the target", () => {
    const publish = vi.fn();
    const catchUp = createDeliveryCatchUp(publish);

    catchUp.observe(live(10, 14), 10);
    catchUp.progress(12);
    catchUp.progress(14);
    catchUp.progress(15);

    expect(publish.mock.calls).toEqual([[{ fromSequence: 10, targetSequence: 14 }], [null]]);
  });

  it("ignores non-live items and ends on a later live without a pending replay", () => {
    const publish = vi.fn();
    const catchUp = createDeliveryCatchUp(publish);

    catchUp.observe({ ...live(10, 20), state: "reconnecting" }, 10);
    expect(publish).not.toHaveBeenCalled();
    catchUp.observe(live(10, 20), 10);
    catchUp.observe(live(10), 10);

    expect(publish.mock.calls.at(-1)).toEqual([null]);
  });

  it("clears without publishing when nothing is pending", () => {
    const publish = vi.fn();
    createDeliveryCatchUp(publish).clear();
    expect(publish).not.toHaveBeenCalled();
  });
});

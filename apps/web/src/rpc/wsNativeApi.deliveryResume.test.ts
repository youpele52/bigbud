import type { OrchestrationDeliveryStreamItem } from "@bigbud/contracts";
import { describe, expect, it } from "vitest";

import { orchestrationEventListeners, rpcClientMock } from "./wsNativeApi.test.helpers";

const consumerId = "consumer-resume";
const cursorKey = `bigbud:orchestration-delivery-cursor:${consumerId}`;

function installStorage(cursor: number | null) {
  const storage = new Map<string, string>([["bigbud:orchestration-delivery-consumer", consumerId]]);
  if (cursor !== null) storage.set(cursorKey, String(cursor));
  const browserStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
    clear: () => storage.clear(),
    key: (index: number) => Array.from(storage.keys())[index] ?? null,
    get length() {
      return storage.size;
    },
  } as Storage;
  Object.defineProperty(window, "sessionStorage", { configurable: true, value: browserStorage });
  Object.defineProperty(window, "localStorage", { configurable: true, value: browserStorage });
  return storage;
}

function batch(serverEpoch: string, sequences: ReadonlyArray<number>) {
  return {
    type: "batch" as const,
    route: "direct-unmanaged" as const,
    consumerId,
    consumerGeneration: 1,
    serverEpoch,
    subscriptionGeneration: 1,
    batchId: `batch-${serverEpoch}-${sequences.join("-")}`,
    events: sequences.map((sequence) => ({ sequence })) as never,
  };
}

function live(acknowledgedSequence: number, replayThroughSequence?: number) {
  return {
    type: "lifecycle" as const,
    route: "direct-unmanaged" as const,
    consumerId,
    consumerGeneration: 1,
    state: "live" as const,
    acknowledgedSequence,
    restartAttempt: 0,
    ...(replayThroughSequence === undefined ? {} : { replayThroughSequence }),
  };
}

/** Subscribes like the root route: apply each batch, then acknowledge through its last event. */
async function subscribeAcknowledging() {
  const { createWsNativeApi } = await import("./wsNativeApi");
  const state = await import("./orchestrationDeliveryState");
  orchestrationEventListeners.clear();
  const api = createWsNativeApi();
  rpcClientMock.orchestration.acknowledgeDelivery.mockImplementation(
    async (input: { appliedThroughSequence: number }) => ({
      accepted: true,
      fenced: false,
      acknowledgedSequence: input.appliedThroughSequence,
    }),
  );
  api.orchestration.onDomainEvent(async (item) => {
    if (item.type !== "batch") return;
    await api.orchestration.acknowledgeDelivery({
      batchId: item.batchId,
      consumerId: item.consumerId,
      consumerGeneration: item.consumerGeneration,
      receivedThroughSequence: item.events.at(-1)!.sequence,
      appliedThroughSequence: item.events.at(-1)!.sequence,
      applicationDurationMs: 1,
    });
  });
  const call = rpcClientMock.orchestration.onDomainEvent.mock.calls.at(-1);
  return {
    state,
    subscriptionInput: call?.[0] as () => { consumerId: string; appliedSequence: number },
    listener: call?.[1] as (item: OrchestrationDeliveryStreamItem) => Promise<void>,
    options: call?.[2] as { onResubscribe: () => void },
  };
}

describe("wsNativeApi — resume after drops and restarts", () => {
  it("persists the cursor on every acknowledged batch, so a crash replays at most one", async () => {
    const storage = installStorage(10);
    const { listener, subscriptionInput } = await subscribeAcknowledging();

    await listener(batch("epoch-1", [11, 12]));
    expect(storage.get(cursorKey)).toBe("12");
    await listener(batch("epoch-1", [13]));
    expect(storage.get(cursorKey)).toBe("13");
    expect(subscriptionInput()).toEqual({ consumerId, appliedSequence: 13 });
    // A batch applied but not yet acknowledged when the renderer dies is the only loss.
    rpcClientMock.orchestration.acknowledgeDelivery.mockReturnValueOnce(new Promise(() => {}));
    void listener(batch("epoch-1", [14, 15]));
    expect(storage.get(cursorKey)).toBe("13");
  });

  it("resumes a reloaded renderer from the persisted sequence after a server restart", async () => {
    const storage = installStorage(13);
    const { listener, subscriptionInput } = await subscribeAcknowledging();

    // A new `serverEpoch` does not reset the cursor: sequences are global in SQLite.
    expect(subscriptionInput()).toEqual({ consumerId, appliedSequence: 13 });
    await listener(batch("epoch-after-restart", [14, 15]));
    expect(storage.get(cursorKey)).toBe("15");
    expect(rpcClientMock.orchestration.acknowledgeDeliveryBaseline).not.toHaveBeenCalled();
  });

  it("reports catching up from a stamped live lifecycle until replay is applied", async () => {
    installStorage(20);
    const { listener, state } = await subscribeAcknowledging();

    await listener(live(20, 25));
    expect(state.getOrchestrationDeliveryCatchUp()).toEqual({
      fromSequence: 20,
      targetSequence: 25,
    });
    await listener(batch("epoch-1", [21, 22, 23]));
    expect(state.getOrchestrationDeliveryCatchUp()).not.toBeNull();
    await listener(batch("epoch-1", [24, 25]));
    expect(state.getOrchestrationDeliveryCatchUp()).toBeNull();
  });

  it("ends catching up on resubscribe and ignores a stamp the cursor already covers", async () => {
    installStorage(30);
    const { listener, options, state } = await subscribeAcknowledging();

    await listener(live(30, 40));
    expect(state.getOrchestrationDeliveryCatchUp()).not.toBeNull();
    options.onResubscribe();
    expect(state.getOrchestrationDeliveryCatchUp()).toBeNull();

    await listener(live(30, 30));
    expect(state.getOrchestrationDeliveryCatchUp()).toBeNull();
    await listener(live(30));
    expect(state.getOrchestrationDeliveryCatchUp()).toBeNull();
  });
});

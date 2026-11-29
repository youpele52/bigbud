import { afterEach, describe, expect, it } from "vitest";

import {
  assistantChunk,
  contiguousFrom,
  directCoordinator,
  isLive,
  makeStoreBackedEngine,
  openDeliveryClient,
} from "./deliveryResume.integration.shared.ts";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

async function setup() {
  const store = await makeStoreBackedEngine();
  const coordinator = directCoordinator();
  cleanups.push(store.dispose, () => coordinator.close());
  return { store, coordinator };
}

const streamedText = (events: ReadonlyArray<{ type: string; payload: unknown }>) =>
  events
    .filter((event) => event.type === "thread.message-sent")
    .map((event) => (event.payload as { text: string }).text)
    .join("");

describe("delivery resume: drop mid-stream", () => {
  it("replays the missed partial assistant text, then continues with the live tail", async () => {
    const { store, coordinator } = await setup();
    const first = openDeliveryClient({
      engine: store.engine,
      coordinator,
      consumerId: "main-window",
      appliedSequence: 0,
    });
    await first.until(isLive);
    for (const [index, text] of ["Hel", "lo, ", "wor"].entries()) {
      await store.commit(assistantChunk(index, text));
    }
    await first.applyThrough(3);
    await first.drop();

    // Streaming continues on the server while the socket is down.
    for (const [index, text] of ["ld", "! Still ", "here"].entries()) {
      await store.append(assistantChunk(index + 3, text));
    }

    const resumed = openDeliveryClient({
      engine: store.engine,
      coordinator,
      consumerId: "main-window",
      appliedSequence: first.applied(),
    });
    const live = await resumed.until(isLive);
    expect(live).toMatchObject({ acknowledgedSequence: 3, replayThroughSequence: 6 });
    await resumed.applyThrough(6);
    await store.commit(assistantChunk(6, "."));
    await store.commit(assistantChunk(7, "", false));
    await resumed.applyThrough(8);

    expect(resumed.recoveries).toEqual([]);
    expect(contiguousFrom(3, resumed.events)).toBe(true);
    expect(resumed.events.map((event) => event.sequence)).toEqual([4, 5, 6, 7, 8]);
    expect(streamedText([...first.events, ...resumed.events])).toBe("Hello, world! Still here.");
    expect(resumed.events.at(-1)?.payload).toMatchObject({ streaming: false });
    await resumed.drop();
  });

  it("does not stamp catching up when the reconnect has nothing to replay", async () => {
    const { store, coordinator } = await setup();
    await store.append(assistantChunk(0, "done", false));

    const client = openDeliveryClient({
      engine: store.engine,
      coordinator,
      consumerId: "caught-up-window",
      appliedSequence: 1,
    });
    const live = await client.until(isLive);

    expect(live).not.toHaveProperty("replayThroughSequence");
    await client.drop();
  });
});

describe("delivery resume: two consumers", () => {
  it("resumes the main window and the floating assistant from their own cursors", async () => {
    const { store, coordinator } = await setup();
    for (let index = 0; index < 10; index += 1) {
      await store.append(assistantChunk(index, `${index}`));
    }

    const main = openDeliveryClient({
      engine: store.engine,
      coordinator,
      consumerId: "main-window",
      appliedSequence: 4,
    });
    const floating = openDeliveryClient({
      engine: store.engine,
      coordinator,
      consumerId: "floating-assistant",
      appliedSequence: 8,
    });
    expect(await main.until(isLive)).toMatchObject({ replayThroughSequence: 10 });
    expect(await floating.until(isLive)).toMatchObject({ replayThroughSequence: 10 });
    await Promise.all([main.applyThrough(10), floating.applyThrough(10)]);

    await store.commit(assistantChunk(10, "live", false));
    await Promise.all([main.applyThrough(11), floating.applyThrough(11)]);

    expect(main.events.map((event) => event.sequence)).toEqual([5, 6, 7, 8, 9, 10, 11]);
    expect(floating.events.map((event) => event.sequence)).toEqual([9, 10, 11]);
    expect(main.recoveries).toEqual([]);
    expect(floating.recoveries).toEqual([]);
    await Promise.all([main.drop(), floating.drop()]);
  });
});

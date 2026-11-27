import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, it, vi } from "vitest";

import { makeSessionQueue } from "./sshOwnerPickerProof.client.session.queue.ts";

/** A task that records overlap: the owner pipe allows exactly one exchange at a time. */
function makeOverlapProbe() {
  let inFlight = 0;
  let maxInFlight = 0;
  const order: number[] = [];
  const task =
    (id: number, ms = 1) =>
    async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      order.push(id);
      await delay(ms);
      inFlight -= 1;
      return id;
    };
  return { task, order, maxInFlight: () => maxInFlight };
}

describe("owner session FIFO queue", () => {
  it("serves many concurrent requests one at a time, in arrival order, with no refusal", async () => {
    const queue = makeSessionQueue();
    const probe = makeOverlapProbe();
    const ids = Array.from({ length: 200 }, (_, index) => index);
    const results = await Promise.all(ids.map((id) => queue.run(probe.task(id, id % 3))));
    expect(results).toEqual(ids);
    expect(probe.order).toEqual(ids);
    expect(probe.maxInFlight()).toBe(1);
    expect(queue.busy()).toBe(false);
  });

  it("starts at once when idle, in the caller's tick", () => {
    const queue = makeSessionQueue();
    let started = false;
    void queue.run(async () => {
      started = true;
    });
    expect(started).toBe(true);
  });

  it("keeps serving after a failed request", async () => {
    const queue = makeSessionQueue();
    const failed = queue.run(async () => {
      throw new Error("boom");
    });
    const next = queue.run(async () => "next");
    await expect(failed).rejects.toThrow("boom");
    await expect(next).resolves.toBe("next");
  });

  it("frees the pipe before the caller continues, so a follow-up request never deadlocks", async () => {
    const queue = makeSessionQueue();
    const outcome = await queue
      .run(async () => {
        throw new Error("credentialRequired");
      })
      .catch(() => queue.run(async () => "inspected"));
    expect(outcome).toBe("inspected");
  });

  it("refuses past its bound as ownerBusy (backpressure), without touching the pipe", async () => {
    const queue = makeSessionQueue({ maxWaiters: 2 });
    let release!: () => void;
    const blocker = queue.run(() => new Promise<void>((resolve) => (release = resolve)));
    const waiting = [queue.run(async () => 1), queue.run(async () => 2)];
    await expect(queue.run(async () => 3)).rejects.toMatchObject({ code: "ownerBusy" });
    release();
    await blocker;
    await expect(Promise.all(waiting)).resolves.toEqual([1, 2]);
  });

  it("times a waiter out typed, and the expired request never starts", async () => {
    const queue = makeSessionQueue({ waitMs: 20 });
    let release!: () => void;
    const blocker = queue.run(() => new Promise<void>((resolve) => (release = resolve)));
    let started = false;
    const waiter = queue.run(async () => {
      started = true;
    });
    await expect(waiter).rejects.toMatchObject({ code: "ownerBusy" });
    release();
    await blocker;
    expect(started).toBe(false);
  });

  it("uses a per-request deadline and code (agent proxy close)", async () => {
    const queue = makeSessionQueue();
    const blocker = queue.run(() => delay(50));
    await expect(
      queue.run(async () => undefined, { waitMs: 5, expiredCode: "operationDenied" }),
    ).rejects.toMatchObject({ code: "operationDenied" });
    await blocker;
  });

  it("drops an aborted waiter before it reaches the pipe", async () => {
    const queue = makeSessionQueue();
    const blocker = queue.run(() => delay(20));
    const controller = new AbortController();
    let started = false;
    const waiter = queue.run(
      async () => {
        started = true;
      },
      { signal: controller.signal },
    );
    controller.abort(new Error("cancelled"));
    await expect(waiter).rejects.toThrow("cancelled");
    await blocker;
    expect(started).toBe(false);
    expect(queue.waiting()).toBe(0);
  });

  it("rejects every waiter ownerUnavailable on close and refuses new requests", async () => {
    const queue = makeSessionQueue();
    const blocker = queue.run(() => delay(20).then(() => "done"));
    const waiters = [queue.run(async () => 1), queue.run(async () => 2)];
    queue.close();
    for (const waiter of waiters)
      await expect(waiter).rejects.toMatchObject({ code: "ownerUnavailable" });
    await expect(blocker).resolves.toBe("done");
    await expect(queue.run(async () => 3)).rejects.toMatchObject({ code: "ownerUnavailable" });
  });

  it("serves interactive work ahead of bulk work, but never starves bulk work", async () => {
    const queue = makeSessionQueue();
    const order: string[] = [];
    let release!: () => void;
    const blocker = queue.run(() => new Promise<void>((resolve) => (release = resolve)));
    const bulk = Array.from({ length: 3 }, (_, index) =>
      queue.run(async () => void order.push(`bulk${index}`)),
    );
    const interactive = Array.from({ length: 10 }, (_, index) =>
      queue.run(async () => void order.push(`term${index}`), { interactive: true }),
    );
    release();
    await Promise.all([blocker, ...bulk, ...interactive]);
    // Four interactive requests, then one waiting bulk request, and so on.
    expect(order.slice(0, 5)).toEqual(["term0", "term1", "term2", "term3", "bulk0"]);
    expect(order.indexOf("bulk1")).toBe(9);
  });

  it("never expires an interactive waiter, and reports dispatch right before it runs", async () => {
    const queue = makeSessionQueue({ waitMs: 5 });
    const blocker = queue.run(() => delay(30));
    const dispatched = vi.fn();
    const poll = queue.run(async () => "polled", { interactive: true, onDispatch: dispatched });
    await delay(15);
    expect(dispatched).not.toHaveBeenCalled();
    await blocker;
    await expect(poll).resolves.toBe("polled");
    expect(dispatched).toHaveBeenCalledTimes(1);
  });
});

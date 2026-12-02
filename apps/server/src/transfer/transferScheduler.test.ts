import { describe, expect, it, vi } from "vitest";

import { TransferScheduler, type ScheduledTransfer } from "./transferScheduler.ts";

interface Job extends ScheduledTransfer {
  readonly name: string;
}
const job = (transferId: string, targetIds: string[], retryAt = 0): Job => ({
  transferId,
  targetIds,
  expiresAt: 100_000,
  retryAt,
  attempts: 0,
  name: transferId,
});
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
};

describe("TransferScheduler", () => {
  it("enforces two active jobs per target while allowing another target to proceed", async () => {
    const gates = [deferred(), deferred(), deferred(), deferred()];
    const run = vi.fn((_item: Job) => gates[run.mock.calls.length - 1]!.promise);
    const scheduler = new TransferScheduler<Job>({
      now: () => 0,
      run,
      onRetry: vi.fn(),
      onExpired: vi.fn(),
    });
    scheduler.enqueue(job("a", ["target"]));
    scheduler.enqueue(job("b", ["target"]));
    scheduler.enqueue(job("c", ["target"]));
    scheduler.enqueue(job("d", ["other"]));
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3));
    expect(scheduler.queuedJobs().map((entry) => entry.transferId)).toEqual(["c"]);
    gates[0]!.resolve();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(4));
    gates[1]!.resolve();
    gates[2]!.resolve();
    gates[3]!.resolve();
  });

  it("backs off a failed job with the 1s then 2s retry schedule", async () => {
    let now = 10_000;
    const run = vi
      .fn()
      .mockRejectedValueOnce(new Error("disconnected"))
      .mockResolvedValue(undefined);
    const onRetry = vi.fn();
    const scheduler = new TransferScheduler<Job>({
      now: () => now,
      run,
      onRetry,
      onExpired: vi.fn(),
    });
    scheduler.enqueue(job("a", ["target"]));
    await vi.waitFor(() => expect(onRetry).toHaveBeenCalledTimes(1));
    expect(onRetry.mock.calls[0]?.[1]).toBe(11_000);
    expect(scheduler.queuedJobs()[0]?.attempts).toBe(1);
    now = 11_000;
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
  });

  it("expires queued work without invoking the lane runner", async () => {
    const onExpired = vi.fn();
    const run = vi.fn();
    const scheduler = new TransferScheduler<Job>({
      now: () => 2_000,
      run,
      onRetry: vi.fn(),
      onExpired,
    });
    scheduler.enqueue({ ...job("expired", ["target"]), expiresAt: 1_000 });
    await vi.waitFor(() => expect(onExpired).toHaveBeenCalledOnce());
    expect(run).not.toHaveBeenCalled();
  });
});

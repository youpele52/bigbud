import { afterEach, describe, expect, it, vi } from "vitest";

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
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("waits for capacity or expiry without scheduling a zero-delay wake", async () => {
    vi.useFakeTimers({ now: 0 });
    const timer = vi.spyOn(globalThis, "setTimeout");
    const gate = deferred();
    const run = vi.fn(() => gate.promise);
    const expired = vi.fn();
    const scheduler = new TransferScheduler<Job>({
      capacityPerTarget: 1,
      run,
      onExpired: expired,
      onRetry: vi.fn(),
    });
    scheduler.enqueue(job("running", ["target"]));
    scheduler.enqueue({ ...job("blocked", ["target"]), expiresAt: 500 });
    expect(timer.mock.calls.map((call) => call[1])).toEqual([500]);
    await vi.advanceTimersByTimeAsync(499);
    expect(expired).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(expired).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ transferId: "blocked" }),
    );
    expect(run).toHaveBeenCalledTimes(1);
    gate.resolve();
  });

  it("disposes pending wakes, retries, and a resume that was waiting for a running job", async () => {
    vi.useFakeTimers({ now: 0 });
    const gate = deferred();
    const run = vi.fn(async () => {
      await gate.promise;
      throw new Error("disconnected");
    });
    const onRetry = vi.fn();
    const onExpired = vi.fn();
    const scheduler = new TransferScheduler<Job>({ capacityPerTarget: 1, run, onRetry, onExpired });
    const active = job("active", ["target"]);
    scheduler.enqueue(active);
    scheduler.suspend(active.transferId);
    scheduler.resume(active);
    scheduler.enqueue(job("waiting", ["other"], 10_000));
    scheduler.dispose();
    gate.resolve();
    scheduler.enqueue(job("new", ["other"]));
    scheduler.resume(active);
    await vi.advanceTimersByTimeAsync(100_000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
    expect(onExpired).not.toHaveBeenCalled();
    expect(scheduler.queuedJobs()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("expires an active job that fails after its retry deadline", async () => {
    vi.useFakeTimers({ now: 0 });
    const gate = deferred();
    const run = vi.fn(async () => {
      await gate.promise;
      throw new Error("disconnected");
    });
    const onExpired = vi.fn();
    const onRetry = vi.fn();
    const scheduler = new TransferScheduler<Job>({ run, onRetry, onExpired });
    scheduler.enqueue({ ...job("a", ["target"]), expiresAt: 500 });
    await vi.advanceTimersByTimeAsync(500);
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(onExpired).toHaveBeenCalledOnce();
    expect(onRetry).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledOnce();
  });

  it("does not requeue a job removed while persisting a retry", async () => {
    vi.useFakeTimers({ now: 0 });
    const saving = deferred();
    const run = vi.fn().mockRejectedValue(new Error("disconnected"));
    const onRetry = vi.fn(() => saving.promise);
    const scheduler = new TransferScheduler<Job>({ run, onRetry, onExpired: vi.fn() });
    scheduler.enqueue(job("a", ["target"]));
    await Promise.resolve();
    expect(onRetry).toHaveBeenCalledOnce();
    scheduler.remove("a");
    saving.resolve();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(scheduler.queuedJobs()).toEqual([]);
    expect(run).toHaveBeenCalledOnce();
  });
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
    vi.useFakeTimers({ now: 10_000 });
    const run = vi
      .fn()
      .mockRejectedValueOnce(new Error("disconnected"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(undefined);
    const onRetry = vi.fn();
    const scheduler = new TransferScheduler<Job>({ run, onRetry, onExpired: vi.fn() });
    scheduler.enqueue(job("a", ["target"]));
    await vi.advanceTimersByTimeAsync(0);
    expect(onRetry.mock.calls[0]?.[1]).toBe(11_000);
    expect(scheduler.queuedJobs()[0]?.attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onRetry.mock.calls[1]?.[1]).toBe(13_000);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(3);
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

import { deferred } from "./Usage.polling.fixture";
import { afterEach, expect, it, vi } from "vitest";
import { USAGE_REFRESH_MS as interval } from "./UsageSummary.polling";
import { createSubscriptionRefreshCoordinator } from "./UsageSubscriptionLimits.polling";

afterEach(() => vi.useRealTimers());

it("runs one concurrent refresh for two viewers, stops with no viewers, and catches up on reopening", async () => {
  vi.useFakeTimers();
  const read = vi.fn(async () => undefined);
  const coordinator = createSubscriptionRefreshCoordinator(read);
  const closePage = coordinator.watch();
  const closePanel = coordinator.watch();
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(1);
  closePage();
  await vi.advanceTimersByTimeAsync(interval);
  expect(read).toHaveBeenCalledTimes(2);
  closePanel();
  await vi.advanceTimersByTimeAsync(interval);
  expect(read).toHaveBeenCalledTimes(2);
  const reopen = coordinator.watch();
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(3);
  reopen();
});

it("joins manual and automatic requests and retries immediately on a quick reopen", async () => {
  vi.useFakeTimers();
  const read = vi.fn(async () => undefined).mockRejectedValueOnce(new Error("offline"));
  const coordinator = createSubscriptionRefreshCoordinator(read);
  const close = coordinator.watch();
  await expect(coordinator.refresh()).rejects.toThrow("offline");
  expect(read).toHaveBeenCalledTimes(1);
  close();
  await vi.advanceTimersByTimeAsync(interval - 1);
  const reopen = coordinator.watch();
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(read).toHaveBeenCalledTimes(2);
  reopen();
});

it("refreshes on each new surface even while another remains open", async () => {
  vi.useFakeTimers();
  const read = vi.fn(async () => undefined);
  const coordinator = createSubscriptionRefreshCoordinator(read);
  const closePage = coordinator.watch();
  await vi.advanceTimersByTimeAsync(100);
  const closePanel = coordinator.watch();
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(2);
  closePanel();
  await vi.advanceTimersByTimeAsync(interval);
  expect(read).toHaveBeenCalledTimes(3);
  closePage();
  await vi.advanceTimersByTimeAsync(interval);
  expect(read).toHaveBeenCalledTimes(3);
});

it.each(["once", "poll"] as const)(
  "serializes a replacement after a closed %s request fails",
  async (mode) => {
    vi.useFakeTimers();
    const old = deferred<void>();
    const read = vi
      .fn(async () => undefined)
      .mockImplementationOnce(async () => {
        await old.promise;
        return undefined;
      });
    const coordinator = createSubscriptionRefreshCoordinator(read);
    const close = coordinator.watch(mode);
    await vi.advanceTimersByTimeAsync(0);
    close();
    const closeAgain = coordinator.watch(mode);
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledOnce();
    old.reject(new Error("disconnected"));
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(2);
    closeAgain();
  },
);

it("drops queued opening demand if the new view closes too", async () => {
  vi.useFakeTimers();
  const old = deferred<void>();
  const read = vi.fn(() => old.promise);
  const coordinator = createSubscriptionRefreshCoordinator(read);
  const close = coordinator.watch();
  await vi.advanceTimersByTimeAsync(0);
  close();
  coordinator.watch("once")();
  old.resolve();
  await vi.advanceTimersByTimeAsync(interval);
  expect(read).toHaveBeenCalledOnce();
});

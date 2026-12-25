import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../rpc/wsRpcClient", () => ({
  getWsRpcClient: () => {
    throw new Error("no transport in unit tests");
  },
}));

import {
  MOMENTS_POOL_RECEIVED_FALLBACK_MS,
  MOMENTS_POOL_RELEASE_GRACE_MS,
  resetMomentsPoolForTests,
  retainMomentsPool,
  useMomentsPoolStore,
} from "./momentsPool.store";

const moment = {
  id: "a",
  slot: "home",
  window: { from: "x", timezone: "utc" },
  message: { title: "A" },
} as const;

describe("moments pool subscription", () => {
  let listener: ((event: { moments: (typeof moment)[] }) => void) | null;
  const unsubscribe = vi.fn();
  const subscribe = vi.fn((next: NonNullable<typeof listener>) => {
    listener = next;
    return unsubscribe;
  });

  beforeEach(() => {
    vi.useFakeTimers();
    listener = null;
    resetMomentsPoolForTests(subscribe as never);
    vi.clearAllMocks();
  });

  afterEach(() => {
    resetMomentsPoolForTests();
    vi.useRealTimers();
  });

  it("subscribes once for every retainer and stores each pool", () => {
    const releaseFirst = retainMomentsPool();
    const releaseSecond = retainMomentsPool();
    expect(subscribe).toHaveBeenCalledOnce();
    expect(useMomentsPoolStore.getState().received).toBe(false);
    listener?.({ moments: [moment] });
    expect(useMomentsPoolStore.getState()).toEqual({ moments: [moment], received: true });
    releaseFirst();
    releaseSecond();
  });

  it("keeps the subscription through the grace period, then drops it and the pool", () => {
    const release = retainMomentsPool();
    listener?.({ moments: [moment] });
    release();
    release();
    vi.advanceTimersByTime(MOMENTS_POOL_RELEASE_GRACE_MS - 1);
    const again = retainMomentsPool();
    expect(subscribe).toHaveBeenCalledOnce();
    again();
    vi.advanceTimersByTime(MOMENTS_POOL_RELEASE_GRACE_MS);
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(useMomentsPoolStore.getState()).toEqual({ moments: [], received: false });
  });

  it("retries on the next retain when no transport is available yet", () => {
    resetMomentsPoolForTests(() => {
      throw new Error("not connected");
    });
    const release = retainMomentsPool();
    // Nothing can arrive, so local moments may be picked meanwhile.
    expect(useMomentsPoolStore.getState()).toEqual({ moments: [], received: true });
    release();
  });

  it("counts a subscription the server cannot serve as received", () => {
    resetMomentsPoolForTests((_listener, onUnavailable) => {
      onUnavailable();
      return () => undefined;
    });
    const release = retainMomentsPool();
    expect(useMomentsPoolStore.getState()).toEqual({ moments: [], received: true });
    release();
  });

  it("counts the pool as received after a fallback when a retrying transport sends nothing", () => {
    const release = retainMomentsPool();
    vi.advanceTimersByTime(MOMENTS_POOL_RECEIVED_FALLBACK_MS - 1);
    expect(useMomentsPoolStore.getState().received).toBe(false);
    vi.advanceTimersByTime(1);
    expect(useMomentsPoolStore.getState()).toEqual({ moments: [], received: true });
    // A pool arriving later still replaces the empty one.
    listener?.({ moments: [moment] });
    expect(useMomentsPoolStore.getState()).toEqual({ moments: [moment], received: true });
    release();
  });

  it("clears the fallback on the first event, and re-arms it for the next subscription", () => {
    const release = retainMomentsPool();
    expect(vi.getTimerCount()).toBe(1);
    listener?.({ moments: [moment] });
    expect(vi.getTimerCount()).toBe(0);
    release();
    vi.advanceTimersByTime(MOMENTS_POOL_RELEASE_GRACE_MS);
    expect(useMomentsPoolStore.getState().received).toBe(false);
    const again = retainMomentsPool();
    expect(vi.getTimerCount()).toBe(1);
    resetMomentsPoolForTests();
    expect(vi.getTimerCount()).toBe(0);
    again();
  });
});

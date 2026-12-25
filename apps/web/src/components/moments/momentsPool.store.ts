/**
 * The server's resolved moments pool on this client. The WebSocket subscription is reference
 * counted by the home surfaces that need it (only while the setting is not `off`) and released
 * after a short grace period, so moving between new chats does not resubscribe each time.
 *
 * `received` turns true with the first pool event, as soon as no event can come (no transport, or
 * an older server without moments), or after {@link MOMENTS_POOL_RECEIVED_FALLBACK_MS} without an
 * event (a disconnected transport keeps retrying and never reports an error). Hosts pick only once
 * it is true, so local triggers never win just by arriving first, yet a slow or offline server
 * cannot hold back local moments; a pool that arrives after the fallback still updates `moments`.
 */
import type { Moment } from "@bigbud/contracts/moments/feed";
import { MOMENTS_WS_METHODS, type MomentsPoolEvent } from "@bigbud/contracts/server/rpc.moments";
import { create } from "zustand";

import { isOptionalWsRpcUnsupported } from "../../rpc/protocol.optionalRpc";
import { getWsRpcClient } from "../../rpc/wsRpcClient";

export const MOMENTS_POOL_RELEASE_GRACE_MS = 30_000;
export const MOMENTS_POOL_RECEIVED_FALLBACK_MS = 3_000;

interface MomentsPoolState {
  readonly moments: readonly Moment[];
  /** The server pool is known (or will never come); false again after the subscription stops. */
  readonly received: boolean;
}

const EMPTY_POOL: MomentsPoolState = { moments: [], received: false };

export const useMomentsPoolStore = create<MomentsPoolState>(() => EMPTY_POOL);

/** Subscribes `listener`; calls `onUnavailable` once it is clear no event will arrive. */
type MomentsPoolSubscriber = (
  listener: (event: MomentsPoolEvent) => void,
  onUnavailable: () => void,
) => () => void;

const subscribeFromServer: MomentsPoolSubscriber = (listener, onUnavailable) => {
  if (isOptionalWsRpcUnsupported(MOMENTS_WS_METHODS.subscribe)) {
    onUnavailable();
    return () => undefined;
  }
  // The transport reports `onError` only when it gives the subscription up for good.
  return getWsRpcClient().server.subscribeMoments(listener, { onError: onUnavailable });
};

let subscriber: MomentsPoolSubscriber = subscribeFromServer;
let retainers = 0;
let unsubscribe: (() => void) | null = null;
let releaseTimer: ReturnType<typeof setTimeout> | null = null;
let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

function clearFallback(): void {
  if (fallbackTimer !== null) clearTimeout(fallbackTimer);
  fallbackTimer = null;
}

function markReceived(): void {
  clearFallback();
  useMomentsPoolStore.setState({ received: true });
}

function stop(): void {
  releaseTimer = null;
  clearFallback();
  unsubscribe?.();
  unsubscribe = null;
  // A later subscription starts from the server's current pool, never a stale one.
  useMomentsPoolStore.setState(EMPTY_POOL);
}

/** Keeps the pool subscription open until the returned release runs. */
export function retainMomentsPool(): () => void {
  retainers += 1;
  if (releaseTimer !== null) {
    clearTimeout(releaseTimer);
    releaseTimer = null;
  }
  if (unsubscribe === null) {
    try {
      unsubscribe = subscriber((event) => {
        clearFallback();
        useMomentsPoolStore.setState({ moments: event.moments, received: true });
      }, markReceived);
      if (!useMomentsPoolStore.getState().received && fallbackTimer === null) {
        fallbackTimer = setTimeout(markReceived, MOMENTS_POOL_RECEIVED_FALLBACK_MS);
      }
    } catch {
      // No transport (yet): local moments may show; the next retain tries the server again.
      unsubscribe = null;
      markReceived();
    }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    retainers -= 1;
    if (retainers === 0) releaseTimer = setTimeout(stop, MOMENTS_POOL_RELEASE_GRACE_MS);
  };
}

/** Tests only: replaces the server subscription and resets every counter and the pool. */
export function resetMomentsPoolForTests(next: MomentsPoolSubscriber = () => () => {}): void {
  if (releaseTimer !== null) clearTimeout(releaseTimer);
  releaseTimer = null;
  clearFallback();
  unsubscribe?.();
  unsubscribe = null;
  retainers = 0;
  subscriber = next;
  useMomentsPoolStore.setState(EMPTY_POOL);
}

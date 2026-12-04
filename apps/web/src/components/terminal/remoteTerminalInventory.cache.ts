import type { TerminalRemoteSession } from "@bigbud/contracts/workspace/terminal.remote.ts";
import { create } from "zustand";

import { readNativeApi } from "../../rpc/nativeApi";
import { withTerminalLifecycleDeadline } from "./terminalLifecycle.operations";

/** A cached first inventory page is reused for this long before a hover fetches again. */
export const REMOTE_INVENTORY_TTL_MS = 30_000;

interface CachedInventory {
  readonly sessions: ReadonlyArray<TerminalRemoteSession>;
  readonly fetchedAt: number;
}

interface RemoteInventoryCacheState {
  readonly byTarget: Readonly<Record<string, CachedInventory>>;
}

/**
 * The last first page of each remote-agent host's shell inventory. Filled when a list opens
 * (or a badge is hovered), never by polling, so sidebar badges stay cheap.
 */
export const useRemoteInventoryCache = create<RemoteInventoryCacheState>(() => ({
  byTarget: {},
}));

export function rememberRemoteInventory(
  target: string,
  sessions: ReadonlyArray<TerminalRemoteSession>,
  now = Date.now(),
): void {
  useRemoteInventoryCache.setState((state) => ({
    byTarget: { ...state.byTarget, [target]: { sessions, fetchedAt: now } },
  }));
}

const inFlight = new Map<string, Promise<void>>();

/**
 * Loads the host's first inventory page unless a fresh one is cached or already loading.
 * Failures are silent: this only warms a count; opening the list reports errors.
 */
export function prefetchRemoteInventory(target: string, now = Date.now()): Promise<void> {
  const cached = useRemoteInventoryCache.getState().byTarget[target];
  if (cached && now - cached.fetchedAt < REMOTE_INVENTORY_TTL_MS) return Promise.resolve();
  const pending = inFlight.get(target);
  if (pending) return pending;
  const inventory = readNativeApi()?.terminal.remoteInventory;
  if (!inventory) return Promise.resolve();
  const load = withTerminalLifecycleDeadline(inventory({ executionTargetId: target, after: "" }))
    .then((page) => rememberRemoteInventory(target, page.sessions))
    .catch(() => undefined)
    .finally(() => inFlight.delete(target));
  inFlight.set(target, load);
  return load;
}

/** Drops a host's cached inventory (it stopped being connected: its shells are unknown now). */
export function forgetRemoteInventory(target: string): void {
  if (!(target in useRemoteInventoryCache.getState().byTarget)) return;
  useRemoteInventoryCache.setState((state) => {
    const { [target]: _dropped, ...rest } = state.byTarget;
    return { byTarget: rest };
  });
}

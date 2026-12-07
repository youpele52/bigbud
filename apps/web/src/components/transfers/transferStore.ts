import type { TransferStartInput } from "@bigbud/contracts/transfer/transfer.rpc.ts";
import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import { useSyncExternalStore } from "react";

import { getWsRpcClient } from "../../rpc/wsRpcClient";
import { abortBrowserUpload } from "./browserUpload.sessions";
import { announceRestartProgress, announceTransfer } from "./transferToasts";

let snapshots: ReadonlyArray<TransferSnapshot> = [];
const listeners = new Set<() => void>();
const transferListeners = new Map<string, Set<(snapshot: TransferSnapshot) => void>>();
const streamUpdatedIds = new Set<string>();
let baselineReady = false;
const pendingBaseline = new Map<string, TransferSnapshot>();
const baselineSnapshots = new Map<string, TransferSnapshot>();
const clearedTransferIds = new Set<string>();
let stop: (() => void) | null = null;
let subscriptionGeneration = 0;
let listRequestGeneration = 0;

function invalidateSubscription() {
  subscriptionGeneration += 1;
  listRequestGeneration += 1;
}

function stopIfIdle() {
  if (listeners.size > 0 || transferListeners.size > 0) return;
  stop?.();
  stop = null;
  invalidateSubscription();
  baselineReady = false;
}

function publish(next: ReadonlyArray<TransferSnapshot>, detectRestarts = false) {
  const visible = next.filter(
    (item) => !item.historyHidden && !clearedTransferIds.has(item.transferId),
  );
  if (detectRestarts) {
    for (const item of visible) {
      const previous = snapshots.find((snapshot) => snapshot.transferId === item.transferId);
      const restartTracked = announceRestartProgress(previous, item);
      if (restartTracked) announceTransfer(item, true);
    }
  }
  snapshots = visible;
  const snapshotsById = new Map(visible.map((snapshot) => [snapshot.transferId, snapshot]));
  for (const [transferId, transferListenersForId] of transferListeners) {
    const snapshot = snapshotsById.get(transferId);
    if (!snapshot) continue;
    for (const listener of transferListenersForId) listener(snapshot);
  }
  for (const listener of listeners) listener();
}

function refreshFromList(items: ReadonlyArray<TransferSnapshot>, detectResume = false) {
  for (const item of items) {
    if (item.historyHidden) clearedTransferIds.add(item.transferId);
  }
  const merged = new Map(
    items
      .filter((item) => !item.historyHidden && !clearedTransferIds.has(item.transferId))
      .map((item) => [item.transferId, item]),
  );
  for (const current of snapshots) {
    if (streamUpdatedIds.has(current.transferId)) merged.set(current.transferId, current);
  }
  publish([...merged.values()], detectResume);
  baselineSnapshots.clear();
  for (const item of items) {
    if (!item.historyHidden && !clearedTransferIds.has(item.transferId))
      baselineSnapshots.set(item.transferId, item);
  }
  for (const item of pendingBaseline.values()) {
    if (!item.historyHidden && !clearedTransferIds.has(item.transferId))
      baselineSnapshots.set(item.transferId, item);
  }
  pendingBaseline.clear();
  baselineReady = true;
  streamUpdatedIds.clear();
}

function refreshFromServer(
  client: ReturnType<typeof getWsRpcClient>["transfers"],
  detectResume: boolean,
  activeSubscriptionGeneration: number,
) {
  const requestGeneration = ++listRequestGeneration;
  void client
    .list()
    .then((items) => {
      if (
        requestGeneration !== listRequestGeneration ||
        activeSubscriptionGeneration !== subscriptionGeneration ||
        !stop
      )
        return;
      refreshFromList(items, detectResume);
    })
    .catch(() => {
      // A failed list is not a baseline; keep buffering stream snapshots for a later retry.
    });
}

function ensureSubscription() {
  if (stop || typeof window === "undefined") return;
  subscriptionGeneration += 1;
  const activeSubscriptionGeneration = subscriptionGeneration;
  baselineReady = false;
  pendingBaseline.clear();
  baselineSnapshots.clear();
  const client = getWsRpcClient().transfers;
  stop = client.subscribe(
    (snapshot) => {
      if (snapshot.historyHidden) {
        clearedTransferIds.add(snapshot.transferId);
        pendingBaseline.delete(snapshot.transferId);
        baselineSnapshots.delete(snapshot.transferId);
        streamUpdatedIds.delete(snapshot.transferId);
        publish(snapshots.filter((item) => item.transferId !== snapshot.transferId));
        return;
      }
      if (clearedTransferIds.has(snapshot.transferId)) return;
      streamUpdatedIds.add(snapshot.transferId);
      if (!baselineReady) {
        pendingBaseline.set(snapshot.transferId, snapshot);
      } else {
        const baseline = baselineSnapshots.get(snapshot.transferId);
        if (baseline && JSON.stringify(baseline) === JSON.stringify(snapshot)) {
          baselineSnapshots.delete(snapshot.transferId);
        } else {
          const previous = snapshots.find((item) => item.transferId === snapshot.transferId);
          const restartTracked = announceRestartProgress(previous, snapshot);
          announceTransfer(snapshot, restartTracked);
          baselineSnapshots.delete(snapshot.transferId);
        }
      }
      const next = new Map(snapshots.map((item) => [item.transferId, item]));
      next.set(snapshot.transferId, snapshot);
      publish([...next.values()]);
    },
    {
      onResubscribe: () => {
        if (activeSubscriptionGeneration !== subscriptionGeneration || !stop) return;
        baselineReady = false;
        pendingBaseline.clear();
        baselineSnapshots.clear();
        refreshFromServer(client, true, activeSubscriptionGeneration);
      },
    },
  );
  refreshFromServer(client, false, activeSubscriptionGeneration);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  ensureSubscription();
  return () => {
    listeners.delete(listener);
    stopIfIdle();
  };
}

export function upsertTransferSnapshot(snapshot: TransferSnapshot) {
  if (snapshot.historyHidden || clearedTransferIds.has(snapshot.transferId)) return;
  streamUpdatedIds.add(snapshot.transferId);
  if (!baselineReady) pendingBaseline.set(snapshot.transferId, snapshot);
  else baselineSnapshots.delete(snapshot.transferId);
  const next = new Map(snapshots.map((item) => [item.transferId, item]));
  next.set(snapshot.transferId, snapshot);
  announceTransfer(snapshot);
  publish([...next.values()]);
}

export function getTransferSnapshots() {
  return snapshots;
}

export async function clearTransferHistory(): Promise<void> {
  const clearedIds = await getWsRpcClient().transfers.clearHistory();
  for (const transferId of clearedIds) clearedTransferIds.add(transferId);
  publish(snapshots.filter((snapshot) => !clearedTransferIds.has(snapshot.transferId)));
}

export function subscribeTransferSnapshot(
  transferId: string,
  listener: (snapshot: TransferSnapshot) => void,
) {
  let transferListenersForId = transferListeners.get(transferId);
  if (!transferListenersForId) {
    transferListenersForId = new Set();
    transferListeners.set(transferId, transferListenersForId);
  }
  transferListenersForId.add(listener);
  ensureSubscription();
  const current = snapshots.find((snapshot) => snapshot.transferId === transferId);
  if (current) listener(current);
  return () => {
    transferListenersForId?.delete(listener);
    if (
      transferListeners.get(transferId) === transferListenersForId &&
      transferListenersForId?.size === 0
    )
      transferListeners.delete(transferId);
    stopIfIdle();
  };
}

export function useTransferSnapshots() {
  return useSyncExternalStore(subscribe, getTransferSnapshots, getTransferSnapshots);
}

export async function startTransfer(input: TransferStartInput) {
  return getWsRpcClient().transfers.start(input);
}

export async function controlTransfer(
  action: "pause" | "resume" | "cancel",
  transferId: TransferSnapshot["transferId"] | "all",
) {
  if (action === "cancel" && abortBrowserUpload(transferId) > 0) return;
  return getWsRpcClient().transfers[action](transferId);
}

export function __resetTransferStoreForTests() {
  stop?.();
  stop = null;
  invalidateSubscription();
  snapshots = [];
  baselineReady = false;
  pendingBaseline.clear();
  baselineSnapshots.clear();
  streamUpdatedIds.clear();
  clearedTransferIds.clear();
  listeners.clear();
  transferListeners.clear();
}

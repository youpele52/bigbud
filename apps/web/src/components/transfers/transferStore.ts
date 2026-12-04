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
let stop: (() => void) | null = null;

function stopIfIdle() {
  if (listeners.size > 0 || transferListeners.size > 0) return;
  stop?.();
  stop = null;
}

function publish(next: ReadonlyArray<TransferSnapshot>, detectRestarts = false) {
  if (detectRestarts) {
    for (const item of next) {
      const previous = snapshots.find((snapshot) => snapshot.transferId === item.transferId);
      const restartTracked = announceRestartProgress(previous, item);
      if (restartTracked) announceTransfer(item, true);
    }
  }
  snapshots = next;
  const snapshotsById = new Map(next.map((snapshot) => [snapshot.transferId, snapshot]));
  for (const [transferId, transferListenersForId] of transferListeners) {
    const snapshot = snapshotsById.get(transferId);
    if (!snapshot) continue;
    for (const listener of transferListenersForId) listener(snapshot);
  }
  for (const listener of listeners) listener();
}

function refreshFromList(items: ReadonlyArray<TransferSnapshot>, detectResume = false) {
  const merged = new Map(items.map((item) => [item.transferId, item]));
  for (const current of snapshots) {
    if (streamUpdatedIds.has(current.transferId)) merged.set(current.transferId, current);
  }
  publish([...merged.values()], detectResume);
  streamUpdatedIds.clear();
}

function ensureSubscription() {
  if (stop || typeof window === "undefined") return;
  const client = getWsRpcClient().transfers;
  stop = client.subscribe(
    (snapshot) => {
      streamUpdatedIds.add(snapshot.transferId);
      if (streamUpdatedIds.size > 512) {
        const oldest = streamUpdatedIds.values().next().value;
        if (oldest) streamUpdatedIds.delete(oldest);
      }
      const previous = snapshots.find((item) => item.transferId === snapshot.transferId);
      const restartTracked = announceRestartProgress(previous, snapshot);
      announceTransfer(snapshot, restartTracked);
      const next = new Map(snapshots.map((item) => [item.transferId, item]));
      next.set(snapshot.transferId, snapshot);
      publish([...next.values()]);
    },
    {
      onResubscribe: () => {
        streamUpdatedIds.clear();
        void client
          .list()
          .then((items) => refreshFromList(items, true))
          .catch(() => undefined);
      },
    },
  );
  void client
    .list()
    .then((items) => refreshFromList(items))
    .catch(() => undefined);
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
  const next = new Map(snapshots.map((item) => [item.transferId, item]));
  next.set(snapshot.transferId, snapshot);
  announceTransfer(snapshot);
  publish([...next.values()]);
}

export function getTransferSnapshots() {
  return snapshots;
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
  snapshots = [];
  listeners.clear();
  transferListeners.clear();
}

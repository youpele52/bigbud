import { LOCAL_EXECUTION_TARGET_ID } from "@bigbud/contracts/core/baseSchemas";
import { SSH_HOST_PHRASE } from "@bigbud/contracts/constants/sshHost.constant.ts";
import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";

import { nameSshTargetNow } from "../remote/SshTargetLine.target";
import { toastManager } from "../ui/toast";

const activeToastIds = new Map<string, string>();
const restartingTransfers = new Map<string, "queued" | "scanning" | "running">();
const resumedTransferIds = new Set<string>();
let restartToastId: string | null = null;

export function resetResumingTransfers() {
  restartingTransfers.clear();
  resumedTransferIds.clear();
  if (restartToastId) toastManager.close(restartToastId);
  restartToastId = null;
}

function updateRestartToast() {
  if (restartingTransfers.size === 0) {
    if (restartToastId) toastManager.close(restartToastId);
    restartToastId = null;
    return;
  }
  const counts = { queued: 0, scanning: 0, running: 0 };
  for (const phase of restartingTransfers.values()) counts[phase] += 1;
  const total = restartingTransfers.size;
  const allRunning = counts.running === total;
  const progress = [
    counts.queued ? `${counts.queued} queued` : null,
    counts.scanning ? `${counts.scanning} scanning` : null,
    counts.running ? `${counts.running} running` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const toast = {
    type: allRunning ? ("success" as const) : ("loading" as const),
    title: allRunning
      ? `${total} ${total === 1 ? "transfer" : "transfers"} resumed`
      : `Resuming ${total} ${total === 1 ? "transfer" : "transfers"}`,
    description: allRunning ? "Interrupted transfers are running again." : progress,
    timeout: allRunning ? undefined : 0,
  };
  if (restartToastId) toastManager.update(restartToastId, toast);
  else restartToastId = toastManager.add(toast);
  if (allRunning) {
    for (const transferId of restartingTransfers.keys()) resumedTransferIds.add(transferId);
    while (resumedTransferIds.size > 512) {
      const oldest = resumedTransferIds.values().next().value;
      if (oldest) resumedTransferIds.delete(oldest);
    }
    restartingTransfers.clear();
    restartToastId = null;
  }
}

const restartPhaseOrder = { queued: 0, scanning: 1, running: 2 } as const;
const transferPhase = (state: TransferSnapshot["state"]) =>
  state === "queued" || state === "scanning" || state === "running" ? state : null;

/** Tracks resumed interrupted transfers across queued, scanning, and running updates. */
export function announceRestartProgress(
  previous: TransferSnapshot | undefined,
  snapshot: TransferSnapshot,
) {
  const wasInterrupted = previous?.state === "paused" && previous.reason === "interrupted";
  const phase = transferPhase(snapshot.state);
  if (resumedTransferIds.has(snapshot.transferId)) {
    if (!phase) resumedTransferIds.delete(snapshot.transferId);
    else return true;
  }
  const isRestart = restartingTransfers.has(snapshot.transferId) || wasInterrupted;
  if (!isRestart) return false;

  const oldPhase = restartingTransfers.get(snapshot.transferId);
  if (phase && (!oldPhase || restartPhaseOrder[phase] > restartPhaseOrder[oldPhase])) {
    restartingTransfers.set(snapshot.transferId, phase);
  } else if (!phase) {
    restartingTransfers.delete(snapshot.transferId);
  }
  if (restartingTransfers.size > 512) {
    const oldest = restartingTransfers.keys().next().value;
    if (oldest) restartingTransfers.delete(oldest);
  }
  updateRestartToast();
  return true;
}
const terminal = new Set(["done", "doneWithWarnings", "failed", "cancelled", "expired"]);
const announcedTerminalIds = new Set<string>();

function transferWorkspaceName(snapshot: TransferSnapshot) {
  const targetId = snapshot.executionTargetId;
  if (!targetId) return null;
  if (targetId === LOCAL_EXECUTION_TARGET_ID) return "this computer";
  return nameSshTargetNow(targetId, SSH_HOST_PHRASE);
}

function directionalTransferTitle(snapshot: TransferSnapshot, completed: boolean) {
  if (!snapshot.direction) return completed ? "Transfer complete" : "Transfer in progress";
  const count = completed ? snapshot.filesDone || snapshot.filesTotal : snapshot.filesTotal;
  const items = `${count} item${count === 1 ? "" : "s"}`;
  const workspace = transferWorkspaceName(snapshot);
  if (!completed && !count) {
    const action = snapshot.direction === "upload" ? "upload" : "download";
    const host = workspace ? ` ${action === "upload" ? "to" : "from"} ${workspace}` : "";
    return snapshot.state === "paused" ? `Paused ${action}${host}` : `Preparing ${action}${host}`;
  }
  if (snapshot.direction === "upload") {
    return `${completed ? "Uploaded" : "Uploading"} ${items}${workspace ? ` to ${workspace}` : ""}${completed ? "" : "…"}`;
  }
  return `${completed ? "Downloaded" : "Downloading"} ${items}${workspace ? ` from ${workspace}` : ""}${completed ? "" : "…"}`;
}

export function announceTransfer(snapshot: TransferSnapshot, restartTracked = false) {
  const oldId = activeToastIds.get(snapshot.transferId);
  const label = snapshot.reason ?? `${snapshot.filesDone} of ${snapshot.filesTotal} files`;
  if (terminal.has(snapshot.state)) {
    if (announcedTerminalIds.has(snapshot.transferId)) return;
    announcedTerminalIds.add(snapshot.transferId);
    if (announcedTerminalIds.size > 512) {
      const oldest = announcedTerminalIds.values().next().value;
      if (oldest) announcedTerminalIds.delete(oldest);
    }
  }
  if (snapshot.state === "done" || snapshot.state === "doneWithWarnings") {
    if (oldId) toastManager.close(oldId);
    activeToastIds.delete(snapshot.transferId);
    const directionalTitle = directionalTransferTitle(snapshot, true);
    toastManager.add({
      type: snapshot.state === "done" ? "success" : "warning",
      title: snapshot.state === "done" ? directionalTitle : `${directionalTitle} with warnings`,
      description:
        snapshot.state === "doneWithWarnings"
          ? `${snapshot.warnings.length} transfer warning${snapshot.warnings.length === 1 ? "" : "s"}.`
          : label,
    });
    return;
  }
  if (snapshot.state === "failed") {
    if (oldId) toastManager.close(oldId);
    activeToastIds.delete(snapshot.transferId);
    const workspace = transferWorkspaceName(snapshot);
    const title =
      snapshot.direction === "upload"
        ? `Upload${workspace ? ` to ${workspace}` : ""} failed`
        : snapshot.direction === "download"
          ? `Download${workspace ? ` from ${workspace}` : ""} failed`
          : "Transfer failed";
    toastManager.add({ type: "error", title, description: label });
    return;
  }
  if (terminal.has(snapshot.state)) {
    if (oldId) toastManager.close(oldId);
    activeToastIds.delete(snapshot.transferId);
    return;
  }
  if (restartTracked) {
    if (oldId) toastManager.close(oldId);
    activeToastIds.delete(snapshot.transferId);
    return;
  }
  const progress = {
    type: "loading" as const,
    title: directionalTransferTitle(snapshot, false),
    description:
      snapshot.filesTotal > 0
        ? label
        : (snapshot.reason ??
          (snapshot.state === "queued" ? "Waiting to start" : "Reading file information")),
  };
  if (oldId) toastManager.update(oldId, progress);
  else activeToastIds.set(snapshot.transferId, toastManager.add(progress));
}

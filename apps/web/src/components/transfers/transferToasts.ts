import { LOCAL_EXECUTION_TARGET_ID } from "@bigbud/contracts/core/baseSchemas";
import { SSH_HOST_PHRASE } from "@bigbud/contracts/constants/sshHost.constant.ts";
import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";

import { nameSshTargetNow } from "../remote/SshTargetLine.target";
import { toastManager } from "../ui/toast";

const activeToastIds = new Map<string, string>();
const resumingTransferIds = new Set<string>();
let resumeToastId: string | null = null;

export function resetResumingTransfers() {
  resumingTransferIds.clear();
  resumeToastId = null;
}

export function announceResumingTransfer(transferId: string) {
  resumingTransferIds.add(transferId);
  if (resumingTransferIds.size > 512) {
    const oldest = resumingTransferIds.values().next().value;
    if (oldest) resumingTransferIds.delete(oldest);
  }
  const title = `Resuming ${resumingTransferIds.size} transfers`;
  if (resumeToastId) {
    toastManager.update(resumeToastId, { type: "loading", title, timeout: 6_000 });
  } else {
    resumeToastId = toastManager.add({ type: "loading", title, timeout: 6_000 });
  }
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
  if (snapshot.direction === "upload") {
    return `${completed ? "Uploaded" : "Uploading"} ${items}${workspace ? ` to ${workspace}` : ""}${completed ? "" : "…"}`;
  }
  return `${completed ? "Downloaded" : "Downloading"} ${items}${workspace ? ` from ${workspace}` : ""}${completed ? "" : "…"}`;
}

export function announceTransfer(snapshot: TransferSnapshot) {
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
  if (oldId) {
    toastManager.update(oldId, {
      type: "loading",
      title: directionalTransferTitle(snapshot, false),
      description: `${snapshot.filesDone} of ${snapshot.filesTotal} files`,
    });
    return;
  }
  activeToastIds.set(
    snapshot.transferId,
    toastManager.add({
      type: "loading",
      title: directionalTransferTitle(snapshot, false),
      description: `${snapshot.filesDone} of ${snapshot.filesTotal} files`,
    }),
  );
}

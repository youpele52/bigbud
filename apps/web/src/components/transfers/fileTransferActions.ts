import { useSyncExternalStore } from "react";
import { getWsRpcClient } from "../../rpc/wsRpcClient";
import { toastManager } from "../ui/toast";
import { downloadWorkspaceFile } from "./workspaceFileDownload";

const downloadGrantIds = new Map<string, string>();
const publishedDragIds = new Map<string, string>();
const pendingRegistration = new Map<string, Promise<string | null>>();
const dragIdListeners = new Set<() => void>();

function publishedKey(transferId: string, path: string) {
  return `${transferId}\0${path}`;
}

function notifyDragIdListeners() {
  for (const listener of dragIdListeners) listener();
}

export function subscribeTransferDragIds(listener: () => void) {
  dragIdListeners.add(listener);
  return () => dragIdListeners.delete(listener);
}

export function getPublishedTransferDragId(transferId: string, path: string) {
  return publishedDragIds.get(publishedKey(transferId, path)) ?? null;
}

export function usePublishedTransferDragId(transferId: string, path: string | null) {
  return useSyncExternalStore(
    subscribeTransferDragIds,
    () => (path ? getPublishedTransferDragId(transferId, path) : null),
    () => null,
  );
}

function publishedDragBridge() {
  return typeof window === "undefined" ? undefined : window.desktopBridge;
}

export function canRegisterPublishedTransferDrag(transferId: string) {
  const bridge = publishedDragBridge();
  return Boolean(
    downloadGrantIds.get(transferId) &&
    bridge?.transferRegisterPublishedFile &&
    bridge.transferStartDrag,
  );
}

export async function registerPublishedTransferDrag(
  transferId: string,
  destinationPath: string,
): Promise<string | null> {
  const key = publishedKey(transferId, destinationPath);
  const existing = publishedDragIds.get(key);
  if (existing) return existing;
  const pending = pendingRegistration.get(key);
  if (pending) return pending;
  const grantId = downloadGrantIds.get(transferId);
  const bridge = publishedDragBridge();
  if (!grantId || !bridge?.transferRegisterPublishedFile) return null;
  const registration = (async () => {
    try {
      const assertion = await getWsRpcClient().transfers.getPublishedGrant({
        transferId,
        destinationPath,
      });
      const dragId = await bridge.transferRegisterPublishedFile(grantId, assertion);
      if (typeof dragId !== "string" || dragId.length === 0) return null;
      publishedDragIds.set(key, dragId);
      if (publishedDragIds.size > 512) {
        const oldest = publishedDragIds.keys().next().value;
        if (oldest) publishedDragIds.delete(oldest);
      }
      notifyDragIdListeners();
      return dragId;
    } finally {
      pendingRegistration.delete(key);
    }
  })();
  pendingRegistration.set(key, registration);
  return registration;
}

export function startPublishedTransferDrag(
  transferId: string,
  destinationPath: string,
  dragId: string,
) {
  const key = publishedKey(transferId, destinationPath);
  if (publishedDragIds.get(key) !== dragId) return false;
  const bridge = publishedDragBridge();
  if (!bridge) return false;
  const started = bridge.transferStartDrag(dragId);
  publishedDragIds.delete(key);
  notifyDragIdListeners();
  return started;
}

export function getTransferDownloadGrantId(transferId: string) {
  return downloadGrantIds.get(transferId);
}

export async function downloadRemoteEntryToWorkspace(input: {
  readonly sourceTargetId: string;
  readonly sourceRoot: string;
  readonly sourceRelativePath: string;
  readonly destinationTargetId: string;
  readonly destinationRoot: string;
  readonly destinationRelativePath: string;
}) {
  try {
    await getWsRpcClient().transfers.start({
      sources: [
        {
          kind: "workspace",
          executionTargetId: input.sourceTargetId,
          workspaceRoot: input.sourceRoot,
          relativePath: input.sourceRelativePath,
        },
      ],
      destination: {
        kind: "workspace",
        executionTargetId: input.destinationTargetId,
        workspaceRoot: input.destinationRoot,
        relativePath: input.destinationRelativePath,
      },
      placement: "tree",
      sourceGrants: [],
    });
  } catch (error) {
    toastManager.add({
      type: "error",
      title: "Unable to start download",
      description: error instanceof Error ? error.message : "The transfer could not be started.",
    });
  }
}

export async function downloadRemoteEntry(input: {
  readonly executionTargetId: string;
  readonly workspaceRoot: string;
  readonly relativePath: string;
  readonly kind: "file" | "directory";
  readonly saveAs: boolean;
}) {
  const bridge = window.desktopBridge;
  if (!bridge) {
    if (input.kind === "directory") {
      toastManager.add({
        type: "warning",
        title: "Folder download unavailable",
        description: "Folder downloads need the desktop app",
      });
      return;
    }
    await downloadWorkspaceFile(input);
    return;
  }
  try {
    const grantResult = input.saveAs
      ? await bridge.transferPickDestination(input.executionTargetId)
      : await bridge.transferGrantDownloadsPath(input.executionTargetId);
    if (!grantResult) return;
    const transferId = await getWsRpcClient().transfers.start({
      sources: [
        {
          kind: "workspace",
          executionTargetId: input.executionTargetId,
          workspaceRoot: input.workspaceRoot,
          relativePath: input.relativePath,
        },
      ],
      destination: { kind: "local", path: grantResult.path },
      placement: "tree",
      sourceGrants: [],
      destinationGrant: grantResult.grant,
    });
    downloadGrantIds.set(transferId, grantResult.grantId);
    notifyDragIdListeners();
    if (downloadGrantIds.size > 512) {
      const oldest = downloadGrantIds.keys().next().value;
      if (oldest) downloadGrantIds.delete(oldest);
    }
  } catch (error) {
    toastManager.add({
      type: "error",
      title: "Unable to start download",
      description: error instanceof Error ? error.message : "The transfer could not be started.",
    });
  }
}

import { isRemoteExecutionTargetId } from "@bigbud/contracts/core/baseSchemas";
import type {
  TransferPublished,
  TransferSnapshot,
} from "@bigbud/contracts/transfer/transfer.schema.ts";
import { isAbsolutePath, isWindowsAbsolutePath } from "@bigbud/shared/path";

import { beginVerifiedRemoteExecutionTargetAccess } from "~/hooks/useRemoteExecutionAccessGate.verified";
import { openWithSystemDefault } from "~/lib/openSystemPath";
import { isBoundBackendWindow } from "~/rpc/backendScope.state";
import { resolveWorkspaceExecutionTargetId } from "~/lib/providerExecutionTargets";
import {
  openDirectoryInFilesPanel,
  openFileInFilesPanel,
} from "~/stores/files/filesPanel.coordinator";
import { lookupFilesPanelEntryKind } from "~/stores/files/filesPanel.entryKind";
import { useStore } from "~/stores/main";
import { describeSystemOpenResult } from "../layout/SearchPalette.open.logic";
import { toastManager } from "../ui/toast";

/** Published paths are literal filenames, never chat-style path:line links. */
function filesPanelDestination(path: string, executionTargetId: string) {
  const windows = isWindowsAbsolutePath(path);
  const normalized = (windows ? path.replaceAll("\\", "/") : path).replace(/\/+$/, "") || "/";
  const workspaceRoot = useStore.getState().projects.reduce<string | undefined>((best, project) => {
    if (
      !project.cwd ||
      project.deletingAt ||
      resolveWorkspaceExecutionTargetId(project) !== executionTargetId
    )
      return best;
    const root = (windows ? project.cwd.replaceAll("\\", "/") : project.cwd).replace(/\/+$/, "");
    const comparablePath = windows ? normalized.toLowerCase() : normalized;
    const comparableRoot = windows ? root.toLowerCase() : root;
    const contains =
      comparablePath === comparableRoot || comparablePath.startsWith(`${comparableRoot}/`);
    return contains && (!best || root.length > best.length) ? root || "/" : best;
  }, undefined);
  if (workspaceRoot) {
    return {
      workspaceRoot: /^[A-Za-z]:$/.test(workspaceRoot) ? `${workspaceRoot}/` : workspaceRoot,
      relativePath: normalized.slice(workspaceRoot.length).replace(/^\//, ""),
    };
  }
  const slash = normalized.lastIndexOf("/");
  const root = normalized.slice(0, slash);
  return {
    workspaceRoot: /^[A-Za-z]:$/.test(root) ? `${root}/` : root || "/",
    relativePath: normalized.slice(slash + 1),
  };
}

async function openInFiles(
  path: string,
  kind: TransferPublished["kind"],
  executionTargetId: string,
) {
  const { workspaceRoot, relativePath } = filesPanelDestination(path, executionTargetId);
  if (!kind && relativePath) {
    kind = await lookupFilesPanelEntryKind(workspaceRoot, relativePath, executionTargetId);
    if (!kind) throw new Error("The saved item was not found in its destination folder.");
  }
  if (!kind || kind === "directory")
    openDirectoryInFilesPanel(relativePath, workspaceRoot, executionTargetId);
  else openFileInFilesPanel(relativePath, null, workspaceRoot, executionTargetId);
}

type Destination = Pick<TransferSnapshot, "direction" | "executionTargetId">;

export async function openCompletedTransferItem(
  { direction, executionTargetId }: Destination,
  path: string,
  kind: TransferPublished["kind"],
): Promise<void> {
  const unavailable = () =>
    toastManager.add({ type: "error", title: "Transfer destination is unavailable" });
  if (!isAbsolutePath(path) || path.includes("\0") || !direction) {
    unavailable();
    return;
  }
  const showError = (error: unknown) =>
    toastManager.add({
      type: "error",
      title: "Could not open the transfer item",
      description: error instanceof Error ? error.message : "The destination could not be opened.",
    });
  try {
    if (direction === "upload") {
      if (!executionTargetId) {
        unavailable();
        return;
      }
      if (!isRemoteExecutionTargetId(executionTargetId)) {
        await openInFiles(path, kind, executionTargetId);
        return;
      }
      await beginVerifiedRemoteExecutionTargetAccess({
        executionTargetId,
        cwd: filesPanelDestination(path, executionTargetId).workspaceRoot,
        unavailableTitle: "Could not open the remote transfer item",
        onVerified: async () => {
          try {
            await openInFiles(path, kind, executionTargetId);
          } catch (error) {
            showError(error);
          }
        },
      });
      return;
    }
    if (isBoundBackendWindow() || !window.desktopBridge?.openPath) {
      // A download destination is local to the backend, not necessarily this device.
      await openInFiles(path, kind, "local");
      return;
    }
    const notice = describeSystemOpenResult(await openWithSystemDefault(path));
    if (notice) toastManager.add(notice);
  } catch (error) {
    showError(error);
  }
}

import { isRemoteExecutionTargetId } from "@bigbud/contracts/core/baseSchemas";
import type {
  TransferPublished,
  TransferSnapshot,
} from "@bigbud/contracts/transfer/transfer.schema.ts";
import { isAbsolutePath, isWindowsAbsolutePath } from "@bigbud/shared/path";

import { beginVerifiedRemoteExecutionTargetAccess } from "~/hooks/useRemoteExecutionAccessGate.verified";
import { inAppViewerFor, openWithSystemDefault } from "~/lib/openSystemPath";
import { buildWorkspaceFilePreviewUrl } from "~/lib/workspaceFilePreview";
import { openWorkspacePreviewTab } from "~/lib/workspacePreviewAccess";
import { isBoundBackendWindow } from "~/rpc/backendScope.state";
import { resolveWorkspaceExecutionTargetId } from "~/lib/providerExecutionTargets";
import {
  openDirectoryInFilesPanel,
  openFileInFilesPanel,
} from "~/stores/files/filesPanel.coordinator";
import { lookupFilesPanelEntryKind } from "~/stores/files/filesPanel.entryKind";
import { useStore } from "~/stores/main";
import {
  describeSystemOpenResult,
  REMOTE_UNSUPPORTED_NOTICE,
} from "../layout/SearchPalette.open.logic";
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

async function resolvePublishedKind(
  path: string,
  kind: TransferPublished["kind"],
  executionTargetId: string,
) {
  if (kind) return kind;
  const { relativePath, workspaceRoot } = filesPanelDestination(path, executionTargetId);
  if (!relativePath) return "directory";
  const resolvedKind = await lookupFilesPanelEntryKind(
    workspaceRoot,
    relativePath,
    executionTargetId,
  );
  if (!resolvedKind) throw new Error("The saved item was not found in its destination folder.");
  return resolvedKind;
}

async function openInApp(
  path: string,
  kind: TransferPublished["kind"],
  executionTargetId: string,
): Promise<boolean> {
  const { relativePath, workspaceRoot } = filesPanelDestination(path, executionTargetId);
  const resolvedKind = await resolvePublishedKind(path, kind, executionTargetId);
  if (resolvedKind === "directory") {
    openDirectoryInFilesPanel(relativePath, workspaceRoot, executionTargetId);
    return true;
  }
  if (inAppViewerFor(path)?.panel === "browser") {
    openWorkspacePreviewTab({
      url: buildWorkspaceFilePreviewUrl({
        cwd: workspaceRoot,
        relativePath,
        executionTargetId,
      }),
    });
    return true;
  }
  if (inAppViewerFor(path)?.panel === "files") {
    openFileInFilesPanel(relativePath, null, workspaceRoot, executionTargetId);
    return true;
  }
  return false;
}

async function openUnsupported(absolutePath: string, executionTargetId: string): Promise<void> {
  if (isRemoteExecutionTargetId(executionTargetId) || isBoundBackendWindow()) {
    toastManager.add(REMOTE_UNSUPPORTED_NOTICE);
    return;
  }
  const notice = describeSystemOpenResult(await openWithSystemDefault(absolutePath));
  if (notice) toastManager.add(notice);
}

type Destination = Pick<TransferSnapshot, "direction" | "executionTargetId">;

export async function openCompletedTransferItem(
  { direction, executionTargetId }: Destination,
  path: string,
  kind: TransferPublished["kind"],
): Promise<void> {
  const unavailable = () =>
    toastManager.add({ type: "error", title: "Transfer destination is unavailable" });
  if (
    !isAbsolutePath(path) ||
    path.includes("\0") ||
    path.split(/[\\/]+/).includes("..") ||
    !direction
  ) {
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
        const opened = await openInApp(path, kind, executionTargetId);
        if (!opened) await openUnsupported(path, executionTargetId);
        return;
      }
      await beginVerifiedRemoteExecutionTargetAccess({
        executionTargetId,
        cwd: filesPanelDestination(path, executionTargetId).workspaceRoot,
        unavailableTitle: "Could not open the remote transfer item",
        onVerified: async () => {
          try {
            const opened = await openInApp(path, kind, executionTargetId);
            if (!opened) toastManager.add(REMOTE_UNSUPPORTED_NOTICE);
          } catch (error) {
            showError(error);
          }
        },
      });
      return;
    }
    const resolvedKind = await resolvePublishedKind(path, kind, "local");
    if (resolvedKind === "directory" || inAppViewerFor(path) !== null) {
      await openInApp(path, resolvedKind, "local");
      return;
    }
    await openUnsupported(path, "local");
  } catch (error) {
    showError(error);
  }
}

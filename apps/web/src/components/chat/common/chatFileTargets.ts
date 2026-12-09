import {
  LOCAL_EXECUTION_TARGET_ID,
  type ExecutionTargetId,
} from "@bigbud/contracts/core/baseSchemas";

import { beginVerifiedRemoteExecutionTargetAccess } from "../../../hooks/useRemoteExecutionAccessGate.verified";
import {
  openPathFromChat,
  resolvePathKindFromWorkspace,
} from "../../../stores/files/filesPanel.open";

export function openChatFileTarget(
  targetPath: string,
  workspaceRoot: string | undefined,
  kind: "file" | "directory" = "file",
  /** The target `workspaceRoot` is on (`useFileOpenTarget()`); omitted means local. */
  executionTargetId?: ExecutionTargetId | undefined,
  onMissing?: () => void,
): void {
  void beginVerifiedRemoteExecutionTargetAccess({
    executionTargetId,
    ...(workspaceRoot ? { cwd: workspaceRoot } : {}),
    onVerified: async () => {
      const targetKind = await resolvePathKindFromWorkspace(
        targetPath,
        workspaceRoot,
        executionTargetId,
        kind,
        { requireMatch: true },
      );
      if (!targetKind || targetKind === "missing") {
        if (targetKind === "missing") onMissing?.();
        return;
      }
      await openPathFromChat(targetPath, workspaceRoot, targetKind, executionTargetId);
    },
  }).catch((error) => {
    console.error("Failed to open file:", error);
  });
}

/**
 * Opens a discovered skill or agent file. Discovery reads this computer only, so its absolute
 * `sourcePath` is local whatever thread or project is open.
 */
export function openDiscoveredSourcePath(sourcePath: string): void {
  openChatFileTarget(sourcePath, undefined, "file", LOCAL_EXECUTION_TARGET_ID);
}

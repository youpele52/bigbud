import { startTransfer } from "./transferStore";
import { uploadBrowserFiles } from "./browserUpload";
import { toastManager } from "../ui/toast";

export async function uploadNativeDrop(input: {
  readonly executionTargetId: string;
  readonly workspaceRoot: string;
  readonly relativePath: string;
  readonly files: ReadonlyArray<File>;
}) {
  try {
    const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
    if (!bridge) {
      await uploadBrowserFiles({
        files: input.files,
        destination: {
          executionTargetId: input.executionTargetId,
          workspaceRoot: input.workspaceRoot,
          relativePath: input.relativePath,
        },
      });
      return;
    }
    const grants = await bridge.transferGrantDroppedSources(input.executionTargetId);
    if (!grants?.length) {
      toastManager.add({
        type: "error",
        title: "Unable to access dropped files",
        description: "The desktop app could not authorize these files. Drop them again to retry.",
      });
      return;
    }
    return await startTransfer({
      sources: grants.map((grant) => ({ kind: "local" as const, path: grant.canonicalLocalPath })),
      destination: {
        kind: "workspace",
        executionTargetId: input.executionTargetId,
        workspaceRoot: input.workspaceRoot,
        relativePath: input.relativePath,
      },
      placement: "tree",
      sourceGrants: grants,
    });
  } catch (error) {
    toastManager.add({
      type: "error",
      title: "Unable to start upload",
      description: error instanceof Error ? error.message : "The transfer could not be started.",
    });
  }
}

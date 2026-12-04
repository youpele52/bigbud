import type { SshOwnerClientWorkspaceClient } from "../../ssh/sshOwnerClient.client.workspace.ts";
import { validTransferStageOperand } from "../../ssh/sshOwnerClient.codec.workspace.ts";
import type { DirectSshUploadCheckpoint } from "../transferJournal.directSshUpload.ts";
import { asTransferStageOwner } from "./stageOwner.ts";

export async function removeDirectSshUploadStages(
  owner: SshOwnerClientWorkspaceClient,
  executionTargetId: string,
  workspaceRoot: string,
  checkpoints: ReadonlyArray<DirectSshUploadCheckpoint>,
): Promise<void> {
  const roots = new Map<
    string,
    { readonly directory: boolean; readonly uploads: { path: string; id: Uint8Array }[] }
  >();
  for (const checkpoint of checkpoints) {
    // A pre-claim intent alone does not prove that the remote stage belongs to us.
    if (checkpoint.phase === "claiming" && checkpoint.uploadId === "") continue;
    if (
      !/^[0-9a-f]{32}$/u.test(checkpoint.uploadId) ||
      !validTransferStageOperand(checkpoint.stagePath, true)
    ) {
      throw new TypeError("Stored Direct SSH resume state has an invalid stage identity.");
    }
    const parts = checkpoint.stagePath.split("/");
    const stageIndex = parts.findIndex((part) => /^\.bigbud-xfer-[0-9a-f]{32}$/u.test(part));
    const stageRoot = parts.slice(0, stageIndex + 1).join("/");
    const isDirectory = stageIndex < parts.length - 1;
    const group = roots.get(stageRoot) ?? { directory: isDirectory, uploads: [] };
    group.uploads.push({ path: checkpoint.stagePath, id: Buffer.from(checkpoint.uploadId, "hex") });
    roots.set(stageRoot, group);
  }
  for (const [stagePath, stage] of roots) {
    for (const upload of stage.uploads) {
      await asTransferStageOwner(owner)
        .workspacePatch({
          executionTargetId,
          workspaceRoot,
          relativePath: upload.path,
          transferStage: true,
          step: "abort",
          uploadId: upload.id,
        })
        .catch(() => undefined);
    }
    await owner.deleteSshOwnerWorkspaceEntry({
      executionTargetId,
      workspaceRoot,
      relativePath: stagePath,
      expectedDirectory: stage.directory,
      transferStage: true,
    });
  }
}

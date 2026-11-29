/**
 * E4d "changed on disk" hint over Direct SSH: one short owner step (`stat` selection) that
 * reports the open file's version (size, mtime, ctime, inode; whole seconds). A file that is
 * gone, or no longer a plain file, answers without a version (the app sees a change). An owner
 * without the step refuses it as invalid operands, so the app stops polling.
 *
 * @module sshOwnerPickerProof.workspace.stat
 */
import type { ProjectFileStatResult } from "@bigbud/contracts/workspace/projectReadPreview.ts";

import { PickerProofOwnerError } from "./sshOwnerPickerProof.client.ts";
import type { PickerProofWorkspaceClient } from "./sshOwnerPickerProof.client.workspace.ts";
import { ownerPaths, versionKey } from "./sshOwnerPickerProof.workspace.preview.ts";

export async function statOwnerFile(
  owner: PickerProofWorkspaceClient,
  input: Parameters<typeof ownerPaths>[0],
  signal?: AbortSignal,
): Promise<ProjectFileStatResult> {
  try {
    const file = await owner.readProofWorkspaceFile({ ...ownerPaths(input), kind: "stat" }, signal);
    return { version: versionKey(file), sizeBytes: file.sizeBytes };
  } catch (error) {
    const code = error instanceof PickerProofOwnerError ? error.code : undefined;
    if (code === "workspacePathDenied") return {};
    if (code === "invalidOperands") return { unsupported: true };
    throw error;
  }
}

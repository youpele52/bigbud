/**
 * E4d "changed on disk" hint over Direct SSH: one short owner step (`stat` selection) that
 * reports the open file's version (size, mtime, ctime, inode; whole seconds). A file that is
 * gone, or no longer a plain file, answers without a version (the app sees a change). An owner
 * without the step refuses it as invalid operands, so the app stops polling.
 *
 * @module sshOwnerClient.workspace.stat
 */
import type { ProjectFileStatResult } from "@bigbud/contracts/workspace/projectReadPreview.ts";

import { SshOwnerClientOwnerError } from "./sshOwnerClient.client.ts";
import type { SshOwnerClientWorkspaceClient } from "./sshOwnerClient.client.workspace.ts";
import { ownerPaths, versionKey } from "./sshOwnerClient.workspace.preview.ts";

export async function statOwnerFile(
  owner: SshOwnerClientWorkspaceClient,
  input: Parameters<typeof ownerPaths>[0],
  signal?: AbortSignal,
): Promise<ProjectFileStatResult> {
  try {
    const file = await owner.readSshOwnerWorkspaceFile(
      { ...ownerPaths(input), kind: "stat" },
      signal,
    );
    return { version: versionKey(file), sizeBytes: file.sizeBytes };
  } catch (error) {
    const code = error instanceof SshOwnerClientOwnerError ? error.code : undefined;
    if (code === "workspacePathDenied") return {};
    if (code === "invalidOperands") return { unsupported: true };
    throw error;
  }
}

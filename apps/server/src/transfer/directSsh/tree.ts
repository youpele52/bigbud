import type { SshOwnerClientWorkspaceClient } from "../../ssh/sshOwnerClient.client.workspace.ts";
import { isDirectSshInternalName } from "./errors.ts";

export interface DirectSshTreeEntry {
  readonly relativePath: string;
  readonly directory: boolean;
}

/** Recursively enumerates an authorized workspace through owner list operations only. */
export async function listDirectSshTree(
  owner: SshOwnerClientWorkspaceClient,
  executionTargetId: string,
  workspaceRoot: string,
  relativeRoot: string,
  signal?: AbortSignal,
): Promise<ReadonlyArray<DirectSshTreeEntry>> {
  const entries: DirectSshTreeEntry[] = [];
  const pending = [relativeRoot];
  while (pending.length > 0) {
    signal?.throwIfAborted();
    const directory = pending.pop()!;
    const result = await owner.listSshOwnerWorkspaceDirectory(
      { executionTargetId, workspaceRoot, relativeDir: directory },
      signal,
    );
    if (result.truncated)
      throw new Error(`Direct SSH directory listing was truncated: ${directory}`);
    for (const child of result.entries) {
      if (child.nameNotUtf8 || isDirectSshInternalName(child.name)) continue;
      const relativePath = directory ? `${directory}/${child.name}` : child.name;
      entries.push({ relativePath, directory: child.directory });
      if (child.directory) pending.push(relativePath);
    }
  }
  return entries;
}

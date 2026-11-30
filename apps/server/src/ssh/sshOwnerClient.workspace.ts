import type { WorkspaceContentSearchOwnerShape } from "../workspace/Services/WorkspaceContentSearchOwner.ts";
import type { WorkspaceDirectoryReadOwnerShape } from "../workspace/Services/WorkspaceDirectoryReadOwner.ts";
import type { WorkspaceFileReadOwnerShape } from "../workspace/Services/WorkspaceFileReadOwner.ts";
import type { WorkspaceIndexReadOwnerShape } from "../workspace/Services/WorkspaceIndexReadOwner.ts";
import type { WorkspaceMutationWatchOwnerShape } from "../workspace/Services/WorkspaceMutationWatchOwner.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.client.ts";
import type { SshOwnerClientWorkspaceClient } from "./sshOwnerClient.client.workspace.ts";
import { MAX_WORKSPACE_STAGED_WRITE_BYTES } from "./sshOwnerClient.codec.workspace.mutation.ts";
import { readOwnerFilePreview } from "./sshOwnerClient.workspace.preview.ts";
import { statOwnerFile } from "./sshOwnerClient.workspace.stat.ts";

export function workspaceContentSearchForSshOwnerClient(
  owner: SshOwnerClientWorkspaceClient,
): WorkspaceContentSearchOwnerShape {
  return {
    async searchFileContents({ executionTargetId, cwd, query, limit }) {
      try {
        return {
          ...(await owner.searchSshOwnerWorkspaceContents({
            executionTargetId,
            workspaceRoot: cwd,
            query,
            limit,
          })),
          notice: "use-managed-agent",
        };
      } catch (error) {
        if (error instanceof SshOwnerClientOwnerError && error.code === "proofRipgrepUnavailable") {
          throw new Error("Command not found: rg", { cause: error });
        }
        throw error;
      }
    },
  };
}

export function workspaceDirectoryForSshOwnerClient(
  owner: SshOwnerClientWorkspaceClient,
): WorkspaceDirectoryReadOwnerShape {
  return {
    listDirectory: ({ executionTargetId, cwd, relativeDir }) =>
      owner.listSshOwnerWorkspaceDirectory({ executionTargetId, workspaceRoot: cwd, relativeDir }),
  };
}

export function workspaceIndexForSshOwnerClient(
  owner: SshOwnerClientWorkspaceClient,
): WorkspaceIndexReadOwnerShape {
  return {
    indexWorkspace: ({ executionTargetId, cwd }) =>
      owner.indexSshOwnerWorkspace({ executionTargetId, workspaceRoot: cwd }),
  };
}

export function workspaceMutationWatchForSshOwnerClient(
  owner: SshOwnerClientWorkspaceClient,
): WorkspaceMutationWatchOwnerShape {
  return {
    snapshotDirectory: ({ executionTargetId, cwd, relativePath }, signal) =>
      owner.snapshotSshOwnerWorkspaceDirectory(
        {
          executionTargetId,
          workspaceRoot: cwd,
          relativeDir: relativePath,
        },
        signal,
      ),
    writeFile: ({ executionTargetId, cwd, relativePath, contents }) =>
      owner.writeSshOwnerWorkspaceFile({
        executionTargetId,
        workspaceRoot: cwd,
        relativePath,
        contents: new TextEncoder().encode(contents),
      }),
    maxWriteBytes: MAX_WORKSPACE_STAGED_WRITE_BYTES,
  };
}

/** The isolated workflow's typed owner port. This is not a server composition layer. */
export function workspaceReadsForSshOwnerClient(
  owner: SshOwnerClientWorkspaceClient,
): WorkspaceFileReadOwnerShape {
  return {
    // Small UTF-8 files in one request; larger or non-UTF-8 files read whole and decoded (E4b).
    // The host's own `test -w` verdict, not permission bits read on this side, marks read only.
    readFilePreview: (input, signal) => readOwnerFilePreview(owner, input, signal),
    statFile: (input, signal) => statOwnerFile(owner, input, signal),
    async readFileRange({ executionTargetId, cwd, relativePath, offset, maxBytes }) {
      const result = await owner.readSshOwnerWorkspaceFile({
        executionTargetId,
        workspaceRoot: cwd,
        relativePath,
        kind: "range",
        offset,
        maxBytes,
      });
      return { bytes: result.data, sizeBytes: result.sizeBytes, truncated: result.truncated };
    },
  };
}

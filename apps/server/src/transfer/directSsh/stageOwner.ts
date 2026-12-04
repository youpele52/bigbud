import type { SshOwnerClientWorkspaceClient } from "../../ssh/sshOwnerClient.client.workspace.ts";
import type {
  WorkspacePatchOperation,
  WorkspacePatchState,
} from "../../ssh/sshOwnerClient.codec.workspacePatch.ts";

/** Local structural view of the coordinator-approved opt-in owner API. */
export type TransferStageOwner = Omit<
  SshOwnerClientWorkspaceClient,
  "createSshOwnerWorkspaceFile" | "createSshOwnerWorkspaceDirectory" | "workspacePatch"
> & {
  createSshOwnerWorkspaceFile(
    input: Parameters<SshOwnerClientWorkspaceClient["createSshOwnerWorkspaceFile"]>[0] & {
      readonly transferStage?: true;
    },
  ): ReturnType<SshOwnerClientWorkspaceClient["createSshOwnerWorkspaceFile"]>;
  createSshOwnerWorkspaceDirectory(
    input: Parameters<SshOwnerClientWorkspaceClient["createSshOwnerWorkspaceDirectory"]>[0] & {
      readonly transferStage?: true;
    },
  ): ReturnType<SshOwnerClientWorkspaceClient["createSshOwnerWorkspaceDirectory"]>;
  workspacePatch(
    input: Omit<WorkspacePatchOperation, "kind"> & {
      readonly executionTargetId: string;
      readonly transferStage?: true;
    },
  ): Promise<WorkspacePatchState>;
};

export const asTransferStageOwner = (owner: SshOwnerClientWorkspaceClient) =>
  owner as TransferStageOwner;

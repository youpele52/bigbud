import type { SshOwnerClientOperation } from "./sshOwnerClient.codec.ts";
import type { Outcome } from "./sshOwnerClient.codec.outcome.ts";
import { invalid } from "./sshOwnerClient.codec.wire.ts";
import type {
  WorkspaceEntryChange,
  WorkspaceEntryInfo,
} from "./sshOwnerClient.codec.workspaceEntry.ts";
import type {
  WorkspacePatchOperation,
  WorkspacePatchState,
} from "./sshOwnerClient.codec.workspacePatch.ts";

type EntryInput = {
  readonly executionTargetId: string;
  readonly workspaceRoot: string;
  readonly relativePath: string;
};

/** W2 T-files session-FS entry verbs (Request 122–124) on one bound target. */
export interface SshOwnerClientWorkspaceEntryClient {
  workspaceEntryInfo(input: EntryInput): Promise<WorkspaceEntryInfo>;
  renameWorkspaceEntry(
    input: EntryInput & { readonly destinationPath: string; readonly replace?: boolean },
  ): Promise<WorkspaceEntryChange>;
  appendWorkspaceFile(
    input: EntryInput & { readonly contents: Uint8Array },
  ): Promise<WorkspaceEntryChange>;
  /** E4c patch-save step (Request 220) on this target's own lane. */
  workspacePatch(
    input: Omit<WorkspacePatchOperation, "kind"> & { readonly executionTargetId: string },
  ): Promise<WorkspacePatchState>;
}

export function makeWorkspaceEntryClient(
  requireTarget: (input: { readonly executionTargetId: string }) => void,
  execute: (operation: SshOwnerClientOperation) => Promise<Exclude<Outcome, { kind: "error" }>>,
): SshOwnerClientWorkspaceEntryClient {
  const change = async (operation: SshOwnerClientOperation) => {
    const outcome = await execute(operation);
    return outcome.kind === "workspaceEntryChange" ? outcome.value : invalid();
  };
  return {
    async workspaceEntryInfo({ executionTargetId, workspaceRoot, relativePath }) {
      requireTarget({ executionTargetId });
      const outcome = await execute({ kind: "workspaceEntryInfo", workspaceRoot, relativePath });
      return outcome.kind === "workspaceEntryInfo" ? outcome.value : invalid();
    },
    renameWorkspaceEntry({
      executionTargetId,
      workspaceRoot,
      relativePath,
      destinationPath,
      replace,
    }) {
      requireTarget({ executionTargetId });
      return change({
        kind: "workspaceRename",
        workspaceRoot,
        relativePath,
        destinationPath,
        ...(replace === true ? { replace } : {}),
      });
    },
    async workspacePatch({ executionTargetId, ...operation }) {
      requireTarget({ executionTargetId });
      const outcome = await execute({ kind: "workspacePatch", ...operation });
      return outcome.kind === "workspacePatchState" ? outcome.value : invalid();
    },
    appendWorkspaceFile({ executionTargetId, workspaceRoot, relativePath, contents }) {
      requireTarget({ executionTargetId });
      // Bind the request to one copy even if the caller mutates its buffer.
      return change({
        kind: "workspaceAppend",
        workspaceRoot,
        relativePath,
        contents: Uint8Array.from(contents),
      });
    },
  };
}

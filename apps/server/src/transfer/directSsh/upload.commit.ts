import type { SshOwnerClientWorkspaceClient } from "../../ssh/sshOwnerClient.client.workspace.ts";
import type { WorkspacePatchState } from "../../ssh/sshOwnerClient.codec.workspacePatch.ts";
import { DirectSshTransferError } from "./errors.ts";
import { asTransferStageOwner } from "./stageOwner.ts";

export async function commitWithReconciliation(
  owner: SshOwnerClientWorkspaceClient,
  input: { readonly executionTargetId: string; readonly workspaceRoot: string },
  relativePath: string,
  uploadId: Uint8Array,
  expectedDigest: string,
): Promise<void> {
  const request = (step: "commit" | "status") =>
    asTransferStageOwner(owner).workspacePatch({
      ...input,
      relativePath,
      transferStage: true,
      step,
      uploadId,
    });
  const committed = (state: Awaited<ReturnType<typeof request>>) =>
    state.refusal === "none" && state.state === 4 && state.resultSha256 === expectedDigest;
  let first;
  try {
    first = await request("commit");
  } catch (cause) {
    return reconcile(cause);
  }
  if (committed(first)) return;
  if (first.refusal !== "none" && first.refusal !== "outcomeUnknown") {
    throw ownerError("Remote upload commit failed.", first.refusal);
  }
  return reconcile();

  async function reconcile(cause?: unknown): Promise<void> {
    let status: WorkspacePatchState;
    try {
      status = await request("status");
    } catch (statusCause) {
      throw unknownOutcome(cause ?? statusCause);
    }
    if (committed(status)) return;
    if (status.refusal === "none" && status.state === 3) {
      try {
        const retried = await request("commit");
        if (committed(retried)) return;
      } catch (retryCause) {
        cause ??= retryCause;
      }
      try {
        status = await request("status");
      } catch (statusCause) {
        throw unknownOutcome(cause ?? statusCause);
      }
      if (committed(status)) return;
    }
    if (status.refusal !== "none" && status.refusal !== "uploadUnknown") {
      throw ownerError("Remote upload status failed.", status.refusal);
    }
    throw unknownOutcome(cause);
  }
}

export function ownerError(message: string, refusal: string): DirectSshTransferError {
  return refusal === "hostToolUnavailable"
    ? new DirectSshTransferError(
        "DIRECT_SSH_HOST_TOOLS",
        "The SSH host is missing required SHA-256 tools. Install the bigbud agent to transfer this file.",
      )
    : new DirectSshTransferError("DIRECT_SSH_OWNER", `${message} (${refusal}).`);
}

function unknownOutcome(cause?: unknown): DirectSshTransferError {
  return new DirectSshTransferError(
    "DIRECT_SSH_OUTCOME_UNKNOWN",
    "Remote upload commit outcome is unknown; keep the private stage for reconciliation.",
    cause === undefined ? undefined : { cause },
  );
}

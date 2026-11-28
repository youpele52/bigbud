/**
 * E4c review finding 1: `projects.writeFileUpload`, one part of a large patch save's inserted
 * bytes, held until the save takes them (`WorkspaceFilePatch.upload`).
 *
 * @module wsRpcHandlers.workspace.upload
 */
import { ProjectWriteFileError } from "@bigbud/contracts/workspace/project.ts";
import type {
  ProjectWriteFileUploadInput,
  ProjectWriteFileUploadResult,
} from "@bigbud/contracts/workspace/projectWritePatch.ts";
import { Effect } from "effect";

import { isLocalExecutionTarget } from "../executionTargets.ts";
import { REMOTE_AGENT_PATCH_MAX_BYTES } from "../remote-agent/remoteAgentWorkspaceClient.patch.ts";
import { PATCH_REFUSAL_COPY } from "../workspace/WorkspaceFilePatch.save.ts";
import {
  PatchServerBusyError,
  PatchUploadTooLargeError,
  receivePatchUploadPart,
} from "../workspace/WorkspaceFilePatch.upload.ts";
import { isWsSshOwnerWorkspaceTarget } from "./wsSshOwnerDev.workspace.create.ts";
import { DIRECT_SSH_PATCH_MAX_BYTES } from "./wsSshOwnerProduction.workspace.patch.ts";

/** What the save's backend takes (second review, finding 1); local saves take no patch. */
export function patchUploadLimit(executionTargetId: string | undefined): number {
  if (isLocalExecutionTarget(executionTargetId)) return 0;
  return isWsSshOwnerWorkspaceTarget(executionTargetId)
    ? DIRECT_SSH_PATCH_MAX_BYTES
    : REMOTE_AGENT_PATCH_MAX_BYTES;
}

/** The connection a request came over (the RPC client id), so uploads stay its own. */
export const patchConnection = (clientId: number | undefined) => `client:${clientId ?? "-"}`;

export function receiveUploadPart(
  input: ProjectWriteFileUploadInput,
  owner: string,
): Effect.Effect<ProjectWriteFileUploadResult, ProjectWriteFileError> {
  return Effect.tryPromise({
    try: async () => ({
      received: await receivePatchUploadPart({
        owner,
        operationId: input.operationId,
        totalBytes: input.totalBytes,
        offset: input.offset,
        data: Buffer.from(input.data, "base64"),
        abort: input.abort,
        maxBytes: patchUploadLimit(input.executionTargetId),
      }),
    }),
    catch: (cause) =>
      cause instanceof PatchServerBusyError
        ? new ProjectWriteFileError({
            message: PATCH_REFUSAL_COPY.serverBusy,
            refusal: "serverBusy",
            writeDisposition: "not-dispatched",
          })
        : cause instanceof PatchUploadTooLargeError
          ? new ProjectWriteFileError({
              message: cause.message,
              refusal: "tooLarge",
              writeDisposition: "not-dispatched",
            })
          : new ProjectWriteFileError({
              message: cause instanceof Error ? cause.message : "The save could not be sent.",
              writeDisposition: "not-dispatched",
            }),
  });
}

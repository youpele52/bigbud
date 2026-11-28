/**
 * E4c patch saves over Direct SSH: the `PatchPort` the shared driver runs on the target's own
 * owner lane (Request 220). Parts travel in 48 KiB frames; the owner sends the host 1 MiB
 * parts and answers how much it holds, so the driver resumes from there after a lost
 * connection, an owner respawn (begin re-attaches) or a full owner queue.
 *
 * @module wsSshOwnerProduction.workspace.patch
 */
import { PickerProofOwnerError } from "../ssh/sshOwnerPickerProof.codec.wire.ts";
import {
  MAX_WORKSPACE_PATCH_FRAME_BYTES,
  type WorkspacePatchEdit,
  type WorkspacePatchOperation,
  type WorkspacePatchState,
} from "../ssh/sshOwnerPickerProof.codec.workspacePatch.ts";
import type { PatchPort, PatchState } from "../workspace/WorkspaceFilePatch.ts";

/** The Direct SSH cap (decision 1). */
export const DIRECT_SSH_PATCH_MAX_BYTES = 256 * 1024 * 1024;

export type OwnerPatchStep = Omit<
  WorkspacePatchOperation,
  "kind" | "workspaceRoot" | "relativePath"
>;

/** Owner failures a later step may recover from (the save resumes, never restarts blindly). */
const TRANSIENT: ReadonlySet<string> = new Set([
  "transportLost",
  "connectionLostNotRetried",
  "connectionTimedOut",
  "ownerBusy",
  "ownerCapacity",
  "ownerUnavailable",
  "targetConnecting",
  "workspaceReadTimedOut",
]);

const STATES = ["uploading", "uploading", "composing", "composed", "committed", "aborted"] as const;
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const id = (uploadId: string) => new Uint8Array(Buffer.from(uploadId, "hex"));

function toState(reply: WorkspacePatchState): PatchState {
  return {
    uploadId: hex(reply.uploadId),
    state: STATES[reply.state] ?? "uploading",
    received: reply.received,
    composed: reply.composed,
    ...(reply.refusal === "none" ? {} : { refusal: reply.refusal }),
    ...(reply.currentSha256 ? { currentSha256: reply.currentSha256 } : {}),
    ...(reply.resultSha256 ? { resultSha256: reply.resultSha256 } : {}),
  };
}

export function makeOwnerPatchPort(options: {
  readonly run: (step: OwnerPatchStep) => Promise<WorkspacePatchState>;
  readonly binding: {
    readonly baseSha256: string;
    readonly baseSize: number;
    readonly resultSha256: string;
    readonly resultSize: number;
    readonly edits: ReadonlyArray<WorkspacePatchEdit>;
  };
}): PatchPort {
  const step = async (operation: OwnerPatchStep) => toState(await options.run(operation));
  return {
    partBytes: MAX_WORKSPACE_PATCH_FRAME_BYTES,
    begin: async (resume) => {
      try {
        return await step({
          step: "begin",
          ...(resume ? { uploadId: id(resume) } : {}),
          binding: {
            baseSha256: new Uint8Array(Buffer.from(options.binding.baseSha256, "hex")),
            baseSize: options.binding.baseSize,
            resultSha256: new Uint8Array(Buffer.from(options.binding.resultSha256, "hex")),
            resultSize: options.binding.resultSize,
            edits: options.binding.edits,
          },
        });
      } catch (cause) {
        if (cause instanceof PickerProofOwnerError && cause.code === "workspaceFileTooLarge")
          return { uploadId: "", state: "aborted", received: 0, composed: 0, refusal: "tooLarge" };
        throw cause;
      }
    },
    part: (uploadId, offset, data) => step({ step: "part", uploadId: id(uploadId), offset, data }),
    compose: (uploadId) => step({ step: "compose", uploadId: id(uploadId) }),
    commit: (uploadId) => step({ step: "commit", uploadId: id(uploadId) }),
    status: (uploadId) => step({ step: "status", uploadId: id(uploadId) }),
    abort: async (uploadId) => {
      await step({ step: "abort", uploadId: id(uploadId) });
    },
    isTransient: (cause) => cause instanceof PickerProofOwnerError && TRANSIENT.has(cause.code),
  };
}

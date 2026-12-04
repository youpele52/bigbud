/**
 * E4c patch saves on the remote agent (`workspace.write-patch` 1.0): the `PatchPort` the
 * shared driver runs. Each step is one `WritePatchRequest` frame on the current connection;
 * after a lost connection the next step reconnects (and reopens the workspace handle), and the
 * driver's `begin` re-attaches to the upload, so parts resume where the agent left off.
 *
 * @module remoteAgentWorkspaceClient.patch
 */
import { randomUUID } from "node:crypto";

import type { PatchPort, PatchRefusal, PatchState } from "../workspace/WorkspaceFilePatch.ts";
import { RemoteAgentConnectionError } from "./remoteAgentConnection.ts";
import {
  REMOTE_AGENT_PATCH_STEP,
  REMOTE_AGENT_WRITE_PATCH_CAPABILITY,
  type RemoteAgentWritePatchEdit,
  type RemoteAgentWritePatchRequest,
  type RemoteAgentWritePatchResponse,
} from "./remoteAgentProtocol.writePatch.ts";
import type { RemoteAgentWorkspaceClient } from "./remoteAgentWorkspaceClient.ts";

/** The agent's patch cap (decision 1). */
export const REMOTE_AGENT_PATCH_MAX_BYTES = 1024 * 1024 * 1024;
/** One part: 1 MiB less room for the envelope under the agent's 1 MiB frame cap. */
export const REMOTE_AGENT_PATCH_PART_BYTES = 1024 * 1024 - 16 * 1024;

export const supportsRemoteAgentPatch = (client: RemoteAgentWorkspaceClient) =>
  client.connection.supportsCapability(REMOTE_AGENT_WRITE_PATCH_CAPABILITY);

const STATES = ["uploading", "uploading", "composing", "composed", "committed", "aborted"] as const;

const REFUSALS: Readonly<Record<string, PatchRefusal>> = {
  WRITE_CONFLICT: "conflict",
  // The base moved under a compose step: the host dropped the staged result.
  FILE_CHANGED: "conflict",
  UPLOAD_UNKNOWN: "uploadUnknown",
  UPLOAD_OUT_OF_ORDER: "outOfOrder",
  INSUFFICIENT_SPACE: "insufficientSpace",
  FILE_NOT_WRITABLE: "fileNotWritable",
  PATCH_MISMATCH: "patchMismatch",
  WRITE_LIMIT_EXCEEDED: "tooLarge",
  SYMLINK_COMPONENT: "notRegular",
  NOT_REGULAR_FILE: "notRegular",
  UNKNOWN_OUTCOME: "outcomeUnknown",
  WRITE_LOCK_TIMEOUT: "busy",
};

function toState(response: RemoteAgentWritePatchResponse): PatchState {
  const refusal = response.errorCode ? (REFUSALS[response.errorCode] ?? "invalid") : undefined;
  return {
    uploadId: response.uploadId,
    state: STATES[response.state] ?? "uploading",
    received: response.received,
    composed: response.composed,
    ...(refusal ? { refusal } : {}),
    ...(response.currentSha256 ? { currentSha256: response.currentSha256 } : {}),
    ...(response.resultSha256 ? { resultSha256: response.resultSha256 } : {}),
  };
}

export interface RemoteAgentPatchBinding {
  readonly baseSha256: string;
  readonly baseSize: number;
  readonly resultSha256: string;
  readonly resultSize: number;
  readonly edits: ReadonlyArray<RemoteAgentWritePatchEdit>;
}

export function makeRemoteAgentPatchPort(options: {
  readonly resolve: () => Promise<RemoteAgentWorkspaceClient>;
  readonly open: (client: RemoteAgentWorkspaceClient) => Promise<string>;
  readonly path: string;
  readonly operationId: string;
  readonly binding: RemoteAgentPatchBinding;
  readonly signal?: AbortSignal | undefined;
}): PatchPort {
  let client: RemoteAgentWorkspaceClient | undefined;
  let handle: string | undefined;
  let stale = false;

  const connect = async () => {
    if (!client || stale) {
      client = stale && client?.reconnect ? await client.reconnect() : await options.resolve();
      handle = undefined;
      stale = false;
    }
    handle ??= await options.open(client);
    return { client, handle };
  };

  const send = async (
    step: keyof typeof REMOTE_AGENT_PATCH_STEP,
    fields: Partial<RemoteAgentWritePatchRequest>,
  ): Promise<PatchState> => {
    const { client: current, handle: workspaceHandle } = await connect();
    const requestId = randomUUID();
    const value: RemoteAgentWritePatchRequest = {
      requestId,
      operationId: options.operationId,
      workspaceHandle,
      path: options.path,
      step: REMOTE_AGENT_PATCH_STEP[step],
      uploadId: "",
      baseSha256: "",
      baseSize: 0,
      resultSha256: "",
      resultSize: 0,
      edits: [],
      offset: 0,
      data: new Uint8Array(),
      ...fields,
    };
    try {
      const response = await current.connection.request(
        { type: "writePatchRequest", value },
        (frame) => frame.type === "writePatchResponse" && frame.value.requestId === requestId,
        options.signal,
      );
      if (response.type !== "writePatchResponse") throw new Error("Unexpected agent reply.");
      return toState(response.value);
    } catch (cause) {
      // The agent forgot the workspace (a new session): reopen it on the next step.
      if (cause instanceof RemoteAgentConnectionError && cause.code === "UNKNOWN_WORKSPACE")
        handle = undefined;
      else if (cause instanceof RemoteAgentConnectionError) stale = true;
      throw cause;
    }
  };

  return {
    partBytes: REMOTE_AGENT_PATCH_PART_BYTES,
    begin: (resume) =>
      send("begin", {
        uploadId: resume ?? "",
        baseSha256: options.binding.baseSha256,
        baseSize: options.binding.baseSize,
        resultSha256: options.binding.resultSha256,
        resultSize: options.binding.resultSize,
        edits: options.binding.edits,
      }),
    part: (uploadId, offset, data) => send("part", { uploadId, offset, data }),
    compose: (uploadId) => send("compose", { uploadId }),
    commit: (uploadId) => send("commit", { uploadId }),
    status: (uploadId) => send("status", { uploadId }),
    abort: async (uploadId) => {
      await send("abort", { uploadId });
    },
    isTransient: (cause) => cause instanceof RemoteAgentConnectionError,
  };
}

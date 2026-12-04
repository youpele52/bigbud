/**
 * Test fixtures for the remote-agent Files preview (E4b): an agent with
 * `workspace.read-full` serving leased parts of an in-memory file, as the Rust agent does.
 *
 * @module WorkspaceRuntime.remote.preview.fixtures
 */
import { createHash } from "node:crypto";

import { Effect } from "effect";

import { RemoteAgentConnectionError } from "../../remote-agent/remoteAgentConnection.ts";
import type { RemoteAgentReadFileRequest } from "../../remote-agent/remoteAgentProtocol.ts";
import {
  RemoteAgentWorkspaceError,
  type RemoteAgentWorkspaceClient,
} from "../../remote-agent/remoteAgentWorkspaceClient.ts";
import { makeRemoteWorkspaceRuntime } from "./WorkspaceRuntime.remote.ts";

export const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export interface FullReadAgentOptions {
  /** Refuse the first part past offset 0 with this agent code. */
  readonly refuseOnce?: string;
  /** Answer the first part past offset 0 as a forgotten workspace handle. */
  readonly forgetWorkspaceOnce?: boolean;
  /** Runs before every part (not releases); may wait or throw. */
  readonly beforePart?: (request: RemoteAgentReadFileRequest) => Promise<void> | void;
}

export function fullReadAgent(
  file: { bytes: Uint8Array; totalBytes?: number },
  options: FullReadAgentOptions = {},
) {
  const requests: Array<{ offset: number; readLease?: string }> = [];
  const released: string[] = [];
  let opens = 0;
  let refused = false;
  let forgotten = false;
  const connection = {
    supportsCapability: (name: string) =>
      name === "workspace.write" || name === "workspace.read-full",
  };
  const client = {
    connection,
    openWorkspace: async () => {
      opens += 1;
      return { accepted: true, errorCode: "", errorMessage: "" };
    },
    readFile: async (request: RemoteAgentReadFileRequest) => {
      const { offset, readLease, maxBytes } = request;
      if (request.releaseLease) {
        released.push(readLease ?? "");
        return { terminal: true, bytes: new Uint8Array(), totalBytes: 0, errorCode: "" };
      }
      requests.push({ offset, ...(readLease === undefined ? {} : { readLease }) });
      await options.beforePart?.(request);
      if (options.forgetWorkspaceOnce && offset > 0 && !forgotten) {
        forgotten = true;
        throw new RemoteAgentConnectionError("UNKNOWN_WORKSPACE: gone", "UNKNOWN_WORKSPACE");
      }
      if (options.refuseOnce && offset > 0 && !refused) {
        refused = true;
        throw new RemoteAgentWorkspaceError(options.refuseOnce, "refused");
      }
      const totalBytes = file.totalBytes ?? file.bytes.byteLength;
      const bytes = file.bytes.slice(offset, offset + maxBytes);
      const last = offset + bytes.byteLength >= totalBytes;
      return {
        requestId: "read",
        operationId: "operation",
        terminal: true,
        bytes,
        totalBytes,
        truncated: !last,
        errorCode: "",
        errorMessage: "",
        modifiedUnixMs: 1_764_288_000_000,
        ...(offset === 0 ? { fileWritable: true, folderWritable: true } : {}),
        ...(last ? { sha256: sha(file.bytes) } : {}),
      };
    },
  } as unknown as RemoteAgentWorkspaceClient;
  return { client, requests, released, opens: () => opens };
}

export const preview = (agent: RemoteAgentWorkspaceClient, relativePath = "logs/big.txt") =>
  Effect.runPromise(
    makeRemoteWorkspaceRuntime({ resolve: async () => agent }).files.readFilePreview({
      executionTargetId: "ssh:host=dev&transport=agent",
      cwd: "/remote/project",
      relativePath,
    }),
  );

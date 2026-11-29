/**
 * Remote-agent Files preview (E4b). An agent with `workspace.read-full` serves a leased,
 * host-hashed full read up to `REMOTE_AGENT_FULL_READ_MAX_BYTES`; an older agent keeps the
 * single 5 MiB preview. Either way the bytes are sniffed and decoded here, and UTF-8 text
 * keeps the agent's guarded-save capability.
 *
 * @module WorkspaceRuntime.remote.preview
 */
import { createHash } from "node:crypto";

import type {
  ProjectFileEditCapability,
  ProjectReadFilePreviewInput,
} from "@bigbud/contracts/workspace/project.ts";

import { RemoteAgentConnectionError } from "../../remote-agent/remoteAgentConnection.ts";
import { remoteAgentRequestDigest } from "../../remote-agent/remoteAgentRequestDigest.ts";
import {
  RemoteAgentWorkspaceError,
  type RemoteAgentWorkspaceClient,
} from "../../remote-agent/remoteAgentWorkspaceClient.ts";
import {
  FULL_READ_BUDGET_WAIT_MS,
  FullReadBudget,
  WorkspaceFullReadBusyError,
} from "../../workspace/WorkspaceFileFullRead.budget.ts";
import {
  FullReadChangedSignal,
  REMOTE_AGENT_FULL_READ_MAX_BYTES,
  type FullReadOutcome,
  type FullReadPort,
} from "../../workspace/WorkspaceFileFullRead.ts";
import {
  previewFromFullRead,
  readFullPreview,
  type FullReadPreview,
} from "../../workspace/WorkspaceFilePreview.fullRead.ts";
import type { WorkspaceTextFormat } from "../../workspace/WorkspaceFileText.ts";
import { sniffWorkspaceFile } from "../../workspace/WorkspaceFileText.sniff.ts";
import {
  REMOTE_AGENT_PATCH_MAX_BYTES,
  supportsRemoteAgentPatch,
} from "../../remote-agent/remoteAgentWorkspaceClient.patch.ts";
import {
  guardedFileEdit,
  hostWriteAccessReadOnly,
  isEditableRelativePath,
  readOnlyFileEdit,
} from "../fileEditCapability.ts";
import { readRemoteFile } from "./WorkspaceRuntime.remote.read.ts";
import { ESCAPED_NAME_REFUSED, entryPathBytes } from "../../workspace/WorkspaceEntryNameEscape.ts";
import {
  withRemoteReadReconnect,
  type RemoteWorkspaceReadResolver,
} from "./WorkspaceRuntime.remote.reconnect.ts";

export const REMOTE_AGENT_WRITE_CAPABILITY = "workspace.write";
export const REMOTE_AGENT_FULL_READ_CAPABILITY = "workspace.read-full";
/** One part: 1 MiB less room for the envelope under the agent's 1 MiB frame cap. */
export const REMOTE_AGENT_FULL_READ_PART_BYTES = 1024 * 1024 - 16 * 1024;
/** What an agent without `workspace.read-full` can preview. */
export const LEGACY_AGENT_PREVIEW_MAX_BYTES = 5 * 1024 * 1024;
/** Agent codes for a part refused because the file changed: start the read again. */
const CHANGED_CODES: ReadonlySet<string> = new Set(["FILE_CHANGED", "READ_LEASE_UNKNOWN"]);
/** Full reads one agent connection runs at once: the agent keeps 8 leases per session. */
export const REMOTE_AGENT_FULL_READS_PER_CONNECTION = 8;
const connectionSlots = new WeakMap<object, FullReadBudget>();
const slotsFor = (connection: object) => {
  let slots = connectionSlots.get(connection);
  if (!slots) {
    slots = new FullReadBudget({
      largeBytes: Number.POSITIVE_INFINITY,
      maxLarge: Number.POSITIVE_INFINITY,
      maxBytes: REMOTE_AGENT_FULL_READS_PER_CONNECTION,
      waitMs: FULL_READ_BUDGET_WAIT_MS,
    });
    connectionSlots.set(connection, slots);
  }
  return slots;
};

interface RemotePreviewInput {
  readonly resolver: RemoteWorkspaceReadResolver;
  readonly target: string;
  readonly open: (
    client: RemoteAgentWorkspaceClient,
    target: string,
    cwd: string,
  ) => Promise<string>;
  readonly preview: ProjectReadFilePreviewInput;
  readonly operationId: string;
  readonly signal?: AbortSignal | undefined;
}

/** The agent forgot the workspace handle (it restarted the session's workspace table). */
const isUnknownWorkspace = (cause: unknown) =>
  cause instanceof RemoteAgentConnectionError && cause.code === "UNKNOWN_WORKSPACE";

/** Maps a refused part to what the read loop does with it. */
function partFailure(cause: unknown): unknown {
  if (cause instanceof RemoteAgentWorkspaceError && CHANGED_CODES.has(cause.code))
    return new FullReadChangedSignal(cause);
  // Crowded out on the host (too many reads at once), not a change to the file.
  if (cause instanceof RemoteAgentWorkspaceError && cause.code === "READ_LEASE_EVICTED")
    return new WorkspaceFullReadBusyError("Too many files are being read on this host.");
  return cause;
}

/**
 * Parts on one connection; a lost connection replays the whole read once (the caller). The
 * workspace is opened once per read and opened again only when the agent no longer knows it.
 */
/** The agent's path operands: text, or (E4d) the raw bytes of a non-UTF-8 name. */
function agentPath(preview: ProjectReadFilePreviewInput) {
  if (!preview.nameEscaped) return { path: preview.relativePath };
  const pathBytes = entryPathBytes(preview.relativePath);
  if (!pathBytes) throw new Error(ESCAPED_NAME_REFUSED);
  return { path: "", pathBytes };
}

function agentPort(input: RemotePreviewInput, client: RemoteAgentWorkspaceClient): FullReadPort {
  const { preview, operationId } = input;
  const target = agentPath(preview);
  const requestDigest = remoteAgentRequestDigest(preview);
  let handle: string | undefined;
  const workspace = async (reopen: boolean) => {
    if (handle === undefined || reopen)
      handle = await input.open(client, input.target, preview.cwd);
    return handle;
  };
  const readOnce = (
    workspaceHandle: string,
    offset: number,
    attempt: number,
    signal: AbortSignal | undefined,
  ) =>
    client.readFile({
      workspaceHandle,
      ...target,
      operationId: `${operationId}-${attempt}-${offset}`,
      requestDigest,
      offset,
      maxBytes: REMOTE_AGENT_FULL_READ_PART_BYTES,
      readLease: `${operationId}-${attempt}`,
      ...(signal === undefined ? {} : { signal }),
    });
  return {
    partBytes: REMOTE_AGENT_FULL_READ_PART_BYTES,
    readPart: async ({ offset, attempt }, signal) => {
      try {
        const response = await readOnce(await workspace(false), offset, attempt, signal).catch(
          async (cause: unknown) => {
            if (!isUnknownWorkspace(cause)) throw cause;
            return readOnce(await workspace(true), offset, attempt, signal);
          },
        );
        return {
          bytes: response.bytes,
          sizeBytes: response.totalBytes,
          version: `${response.totalBytes}:${response.modifiedUnixMs ?? ""}`,
          access: { fileWritable: response.fileWritable, folderWritable: response.folderWritable },
          ...(response.sha256 === undefined ? {} : { sha256: response.sha256 }),
        };
      } catch (cause) {
        throw partFailure(cause);
      }
    },
    // Too large, binary, cancelled or failed early: drop the lease now, not after it idles.
    release: ({ attempt }) => {
      if (handle === undefined) return;
      void client
        .readFile({
          workspaceHandle: handle,
          ...target,
          operationId: `${operationId}-${attempt}-release`,
          requestDigest,
          offset: 1,
          maxBytes: 0,
          readLease: `${operationId}-${attempt}`,
          releaseLease: true,
        })
        .catch(() => undefined);
    },
  };
}

/** An agent without leased reads: the existing single preview, sniffed like a part. */
async function legacyOutcome(
  input: RemotePreviewInput,
  client: RemoteAgentWorkspaceClient,
): Promise<FullReadOutcome> {
  const { preview } = input;
  const response = await readRemoteFile({
    client,
    workspaceHandle: await input.open(client, input.target, preview.cwd),
    ...agentPath(preview),
    operationId: input.operationId,
    requestDigest: remoteAgentRequestDigest(preview),
    offset: 0,
    maxBytes: LEGACY_AGENT_PREVIEW_MAX_BYTES,
  });
  const access = { fileWritable: response.fileWritable, folderWritable: response.folderWritable };
  const sizeBytes = response.totalBytes;
  if (sniffWorkspaceFile(response.bytes).kind === "binary")
    return { kind: "binary", sizeBytes, access };
  if (sizeBytes > LEGACY_AGENT_PREVIEW_MAX_BYTES || response.truncated)
    return {
      kind: "tooLarge",
      head: response.bytes,
      sizeBytes,
      limitBytes: LEGACY_AGENT_PREVIEW_MAX_BYTES,
      access,
    };
  const sha256 = createHash("sha256").update(response.bytes).digest("hex");
  return { kind: "complete", bytes: response.bytes, sha256, access };
}

async function previewOn(
  input: RemotePreviewInput,
  client: RemoteAgentWorkspaceClient,
): Promise<FullReadPreview> {
  const canWrite = client.connection.supportsCapability(REMOTE_AGENT_WRITE_CAPABILITY);
  const canPatch = supportsRemoteAgentPatch(client);
  // E4c: a patch-capable agent saves any lossless text in its own encoding, up to 1 GiB; an
  // older one saves UTF-8 whole (512 KiB), so another encoding stays read only there.
  const utf8Edit =
    (outcome: FullReadOutcome) =>
    (format: WorkspaceTextFormat): ProjectFileEditCapability => {
      if (!canWrite) return readOnlyFileEdit("agentTooOld");
      // E4d: a non-UTF-8 name is read by its bytes and never saved.
      if (input.preview.nameEscaped) return readOnlyFileEdit("nameNotUtf8");
      const access = outcome.kind === "complete" ? outcome.access : {};
      if (!isEditableRelativePath(input.preview.relativePath))
        return hostWriteAccessReadOnly(access) ?? readOnlyFileEdit("unsupportedTarget");
      const denied = hostWriteAccessReadOnly(access);
      if (denied) return denied;
      if (canPatch) return { mode: "guarded", maxBytes: REMOTE_AGENT_PATCH_MAX_BYTES, patch: true };
      return format.encoding === "utf-8"
        ? guardedFileEdit
        : readOnlyFileEdit("encodingNotSaveable");
    };
  // E4d: a large text may go to the app in parts; "Reopen with encoding…" forces a label.
  const options = { parts: input.preview.delivery === "parts", encoding: input.preview.encoding };
  if (!client.connection.supportsCapability(REMOTE_AGENT_FULL_READ_CAPABILITY)) {
    const outcome = await legacyOutcome(input, client);
    return previewFromFullRead(outcome, utf8Edit(outcome), input.signal, options);
  }
  const release = await slotsFor(client.connection).acquire(1, input.signal);
  try {
    return await readFullPreview(
      agentPort(input, client),
      { maxBytes: REMOTE_AGENT_FULL_READ_MAX_BYTES, signal: input.signal, ...options },
      utf8Edit,
    );
  } finally {
    release();
  }
}

/** The agent's Files preview for one file (see the module comment). */
export async function readRemoteFilePreview(input: RemotePreviewInput): Promise<FullReadPreview> {
  input.signal?.throwIfAborted();
  return withRemoteReadReconnect({
    resolver: input.resolver,
    target: input.target,
    operation: (client) => previewOn(input, client),
  });
}

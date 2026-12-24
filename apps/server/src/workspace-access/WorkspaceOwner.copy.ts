import {
  receiptCapacity,
  bindPublicationStage,
  publishWorkspaceStage,
  supportsWorkspacePublication,
} from "./WorkspaceOwner.receipt.ts";
import type { VerifiedReadOwner } from "./WorkspaceOwner.agent.ts";
import type { VerifiedCreateOwner } from "./WorkspaceOwner.create.ts";
import type { WorkspaceOwnerBinding, WorkspaceOwnerResult } from "./WorkspaceOwner.ts";
import { createHash, randomUUID } from "node:crypto";
import type { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import {
  type ChannelOptions,
  publicationResponse,
  closeCopyChannel,
  request,
  copyBindingDigest,
} from "./WorkspaceOwner.copy.channel.ts";
import { matchesWorkspaceOwnerBinding } from "./WorkspaceOwner.ts";

export const WORKSPACE_COPY_CHUNK_BYTES = 256 * 1024;
export const WORKSPACE_COPY_MAX_BYTES = 64 * 1024 * 1024;
export interface WorkspaceCopyVersion {
  readonly size: number;
  readonly version: string;
}
export interface WorkspaceCopyPrefix {
  readonly offset: number;
  readonly digest: string;
}
export interface WorkspaceCopyReader extends WorkspaceCopyVersion {
  read(offset: number, limit: number): Promise<Uint8Array>;
  attest(offset: number): Promise<WorkspaceCopyPrefix>;
  close(): Promise<void>;
}
export interface WorkspaceCopyWriter {
  write(offset: number, bytes: Uint8Array): Promise<number>;
  attest(offset: number): Promise<WorkspaceCopyPrefix>;
  publish(
    prefix: WorkspaceCopyPrefix,
  ): Promise<Extract<WorkspaceOwnerResult, { kind: "written" | "denied" | "outcome-unknown" }>>;
  close(): Promise<void>;
}

// A fresh reader never accepts a different source snapshot. It starts at zero;
// replay and compare any durable prefix through read/write before advancing it.
export async function openWorkspaceCopyReader(
  binding: WorkspaceOwnerBinding,
  authorize: (signal: AbortSignal) => Promise<VerifiedReadOwner | undefined>,
  signal: AbortSignal,
  expected?: WorkspaceCopyVersion,
): Promise<WorkspaceCopyReader> {
  return openCopyChannel({ role: "read", binding, authorize, signal, expected });
}

// Private staging is anonymous and always starts at offset zero. Close drops it;
// never open a writer to retry a potentially dispatched publication.
export async function openWorkspaceCopyWriter(
  binding: WorkspaceOwnerBinding,
  authorize: (signal: AbortSignal) => Promise<VerifiedCreateOwner | undefined>,
  signal: AbortSignal,
  source: WorkspaceCopyVersion,
  stagingId: string,
): Promise<WorkspaceCopyWriter> {
  return openCopyChannel({
    role: "create",
    binding,
    authorize,
    signal,
    expected: source,
    stagingId,
  });
}

// Recovery is only legal for a durable pre-publication checkpoint. Anonymous
// files do not survive a process restart: reconstitute the attested prefix from
// the original version, without granting a pathname to a prior stage.
export async function rebuildWorkspaceCopyPrefix(
  reader: WorkspaceCopyReader,
  writer: WorkspaceCopyWriter,
  checkpoint: WorkspaceCopyVersion & WorkspaceCopyPrefix,
  signal: AbortSignal,
) {
  const { offset, digest, size, version } = checkpoint;
  try {
    signal.throwIfAborted();
    if (
      !validVersion(checkpoint) ||
      reader.version !== version ||
      reader.size !== size ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > size ||
      !hex.test(digest)
    )
      throw fail();
    let position = 0;
    while (position < offset) {
      signal.throwIfAborted();
      const chunk = await reader.read(
        position,
        Math.min(WORKSPACE_COPY_CHUNK_BYTES, offset - position),
      );
      signal.throwIfAborted();
      if (
        !chunk.length ||
        chunk.length > offset - position ||
        (await writer.write(position, chunk)) !== chunk.length
      )
        throw fail();
      position += chunk.length;
    }
    const a = await reader.attest(offset);
    const b = await writer.attest(offset);
    signal.throwIfAborted();
    if (a.offset !== offset || b.offset !== offset || a.digest !== digest || b.digest !== digest)
      throw fail();
    return { offset, digest };
  } catch (error) {
    await Promise.all([reader.close(), writer.close()]);
    throw error;
  }
}

const hex = /^[a-f0-9]{64}$/u;
const empty = new Uint8Array();
const fail = () => new Error("Scoped copy owner refused or changed.");

export function supportsWorkspaceCopy(connection: RemoteAgentConnection, role: "read" | "create") {
  return role === "read"
    ? connection.supportsCapability("workspace.scoped-read", 1)
    : connection.supportsCapability("workspace.scoped-create", 2);
}
function validVersion(value: WorkspaceCopyVersion) {
  return (
    Number.isSafeInteger(value.size) &&
    value.size >= 0 &&
    value.size <= WORKSPACE_COPY_MAX_BYTES &&
    hex.test(value.version)
  );
}
async function openCopyChannel(
  options: ChannelOptions,
): Promise<WorkspaceCopyReader & WorkspaceCopyWriter> {
  const { role, authorize, signal, expected, stagingId } = options;
  const binding = { ...options.binding };
  const { canonicalRoot, rootIdentity, relativePath: leaf, revision } = binding;
  if (
    leaf.includes("/") ||
    binding.backend === "ssh" ||
    revision < 1 ||
    (expected && !validVersion(expected)) ||
    (role === "create" && (!expected || !stagingId || stagingId.length > 256))
  )
    throw fail();
  const expectedVersion = expected?.version ?? "";
  const expectedSize = expected?.size ?? 0;
  const deadline = () => AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  const start = deadline();
  start.throwIfAborted();
  const owner = await authorize(start);
  start.throwIfAborted();
  if (
    !owner ||
    !owner.agentEpoch ||
    !matchesWorkspaceOwnerBinding(owner.binding, binding, false) ||
    !supportsWorkspaceCopy(owner.connection, role) ||
    (role === "create" &&
      binding.publicationId !== undefined &&
      !supportsWorkspacePublication(owner.connection)) ||
    (role === "read" ? !owner.leafIdentity : owner.leafIdentity !== null)
  )
    throw fail();
  const { connection, agentEpoch, leafIdentity } = owner;
  const current = async (abort: AbortSignal) => {
    abort.throwIfAborted();
    const next = await authorize(abort);
    abort.throwIfAborted();
    if (
      next?.connection !== connection ||
      next.agentEpoch !== agentEpoch ||
      next.leafIdentity !== leafIdentity ||
      !matchesWorkspaceOwnerBinding(next.binding, binding, false) ||
      !supportsWorkspaceCopy(connection, role)
    )
      throw fail();
  };
  const openRequestId = randomUUID();
  const bindingDigest = copyBindingDigest({
    role,
    binding,
    agentEpoch,
    leafIdentity,
    expectedVersion,
    expectedSize,
    stagingId,
    openRequestId,
  });
  const header = { bindingDigest, revision, agentEpoch };
  const hasher = createHash("sha256");
  let offset = 0;
  let digest = hasher.copy().digest("hex");
  let handle = "";
  let busy = false;
  let publishing = false;
  let closed: Promise<void> | undefined;
  const close = () => {
    signal.removeEventListener("abort", cancel);
    if (publishing) return Promise.resolve();
    closed ??= closeCopyChannel(connection, header, openRequestId, handle);
    return closed;
  };
  // A failed observation is not permission to reconnect, resume or publish.
  const cancel = () => {
    void close().catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  const opened = await (async () => {
    try {
      const value = await request(
        connection,
        {
          type: "scopedCopyOpenRequest",
          value: {
            ...header,
            requestId: openRequestId,
            role,
            canonicalRoot,
            rootIdentity,
            leaf,
            leafIdentity: leafIdentity ?? "",
            expectedVersion,
            expectedSize,
          },
        },
        start,
      );
      if (
        value.errorCode ||
        !validVersion(value) ||
        !hex.test(value.handle) ||
        value.bindingDigest !== bindingDigest ||
        value.offset !== 0 ||
        value.digest !== digest ||
        value.content.length ||
        value.published ||
        value.closed ||
        (expectedVersion && (value.version !== expectedVersion || value.size !== expectedSize))
      )
        throw fail();
      handle = value.handle;
      await current(start);
      return value;
    } catch (error) {
      await close();
      throw error;
    }
  })();
  const { size, version } = opened;
  const step = async (
    action: "attest" | "read" | "write" | "publish",
    at: number,
    limit = 0,
    content: Uint8Array = empty,
  ) => {
    if (busy || closed || publishing || at !== offset) throw fail();
    busy = true;
    try {
      const abort = deadline();
      if (action === "publish") await bindPublicationStage(binding, handle, version, size, abort);
      await current(abort);
      if (closed) throw fail();
      if (action === "publish") {
        publishing = true;
        signal.removeEventListener("abort", cancel);
        if (binding.publicationId !== undefined) {
          const status = await publishWorkspaceStage(
            { connection, agentEpoch, binding },
            { handle, bindingDigest, openRequestId },
            version,
            size,
            abort,
          );
          return publicationResponse(status, opened, offset, digest);
        }
      }
      const reply = await request(
        connection,
        {
          type: "scopedCopyStepRequest",
          value: {
            ...header,
            requestId: randomUUID(),
            openRequestId,
            handle,
            action,
            offset,
            limit,
            content,
            digest,
          },
        },
        abort,
      );
      if (reply.errorCode) {
        if (publishing && !reply.published && reply.errorCode === "SCOPED_CONFLICT") return reply;
        throw fail();
      }
      if (
        reply.closed ||
        reply.published !== publishing ||
        reply.bindingDigest !== bindingDigest ||
        reply.handle !== handle ||
        reply.size !== size ||
        reply.version !== version ||
        reply.content.length !== (action === "read" ? Math.min(limit, size - offset) : 0)
      )
        throw fail();
      const chunk = action === "read" ? reply.content : content;
      hasher.update(chunk);
      digest = hasher.copy().digest("hex");
      offset += chunk.byteLength;
      if (
        reply.offset !== offset ||
        reply.digest !== digest ||
        (offset === size && digest !== version)
      )
        throw fail();
      if (!publishing) {
        await current(abort);
        if (closed) throw fail();
      }
      return reply;
    } catch (error) {
      await close();
      throw error;
    } finally {
      busy = false;
    }
  };
  return {
    size,
    version,
    close,
    async read(at, limit) {
      if (
        role !== "read" ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > WORKSPACE_COPY_CHUNK_BYTES ||
        at >= size
      )
        throw fail();
      return (await step("read", at, limit)).content;
    },
    async write(at, bytes) {
      if (
        role !== "create" ||
        !bytes.byteLength ||
        bytes.byteLength > WORKSPACE_COPY_CHUNK_BYTES ||
        at + bytes.byteLength > size
      )
        throw fail();
      await step("write", at, 0, new Uint8Array(bytes));
      return bytes.byteLength;
    },
    async attest(at) {
      const reply = await step("attest", at);
      return { offset: reply.offset, digest: reply.digest };
    },
    async publish(prefix) {
      if (
        role !== "create" ||
        prefix.offset !== size ||
        offset !== size ||
        prefix.digest !== version ||
        digest !== version ||
        busy ||
        closed ||
        publishing
      )
        return { kind: "denied", reason: "invalid" };
      try {
        const reply = await step("publish", offset);
        if (reply.errorCode === "SCOPED_CAPACITY") return receiptCapacity;
        if (reply.errorCode === "SCOPED_CONFLICT") return { kind: "denied", reason: "conflict" };
        return { kind: "written", version };
      } catch {
        return publishing ? { kind: "outcome-unknown" } : { kind: "denied", reason: "stale" };
      }
    },
  };
}

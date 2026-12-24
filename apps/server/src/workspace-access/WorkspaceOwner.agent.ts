import { createHash, randomUUID } from "node:crypto";
import type { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import type { ScopedReadFrame } from "../remote-agent/remoteAgentProtocol.scopedRead.ts";
import {
  executeWorkspaceOwner,
  type WorkspaceOwnerBinding,
  type WorkspaceOwnerOperation,
  type WorkspaceOwnerResult,
} from "./WorkspaceOwner.ts";

// Supplied by the authenticated coordinator, not decoded from tool arguments. Revalidate
// the grant, host, account and connection generation on every call; never reconnect here.
export interface VerifiedReadOwner {
  readonly connection: RemoteAgentConnection;
  readonly agentEpoch: string;
  readonly binding: WorkspaceOwnerBinding;
  readonly leafIdentity: string;
}

type ReadOperation = Extract<WorkspaceOwnerOperation, { kind: "read" | "search" | "list" }>;
type Request = Exclude<ScopedReadFrame, { type: "scopedReadResponse" }>;
const stale = { kind: "denied", reason: "stale" } as const;
const unsupported = { kind: "denied", reason: "unsupported" } as const;
function capabilityFor(kind: ReadOperation["kind"]) {
  return kind === "list" ? "workspace.scoped-list" : "workspace.scoped-read";
}

function digest(owner: VerifiedReadOwner, kind: ReadOperation["kind"], limit: number) {
  const b = owner.binding;
  return createHash("sha256")
    .update(
      JSON.stringify([
        capabilityFor(kind),
        owner.agentEpoch,
        b.backend,
        b.hostId,
        b.accountId,
        b.generation,
        b.rootIdentity,
        b.canonicalRoot,
        b.relativePath,
        owner.leafIdentity,
        b.revision,
        b.taskRevision,
        b.leaseId,
        kind,
        limit,
      ]),
    )
    .digest("hex");
}

async function request(connection: RemoteAgentConnection, frame: Request, signal: AbortSignal) {
  const reply = await connection.request(
    frame,
    (r) => r.type === "scopedReadResponse" && r.value.requestId === frame.value.requestId,
    signal,
  );
  if (
    reply.type !== "scopedReadResponse" ||
    reply.value.requestId !== frame.value.requestId ||
    reply.value.bindingDigest !== frame.value.bindingDigest ||
    reply.value.errorCode
  )
    return undefined;
  return reply.value;
}

export async function executeAuthenticatedWorkspaceRead(
  binding: WorkspaceOwnerBinding,
  operation: ReadOperation,
  authorize: (
    kind: ReadOperation["kind"],
    signal: AbortSignal,
  ) => Promise<VerifiedReadOwner | undefined>,
  signal: AbortSignal,
): Promise<WorkspaceOwnerResult> {
  if (signal.aborted) return { kind: "denied", reason: "cancelled" };
  const { kind } = operation;
  const maxBytes = operation.kind === "list" ? 0 : operation.maxBytes;
  const boundLimit = operation.kind === "list" ? operation.maxEntries : maxBytes;
  const capability = capabilityFor(kind);
  if ((kind !== "read" && kind !== "search" && kind !== "list") || binding.backend === "ssh")
    return unsupported;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
  try {
    const owner = await authorize(kind, deadline);
    if (!owner) return stale;
    const { connection, agentEpoch, leafIdentity } = owner;
    const target = { ...owner.binding };
    if (
      !connection.supportsCapability(capability) ||
      !agentEpoch ||
      !leafIdentity ||
      target.revision < 1
    )
      return unsupported;
    const bindingDigest = digest(owner, kind, boundLimit);
    const current = async () => {
      if (deadline.aborted) return false;
      const next = await authorize(kind, deadline);
      return (
        !deadline.aborted &&
        next?.connection === connection &&
        connection.supportsCapability(capability) &&
        digest(next, kind, boundLimit) === bindingDigest
      );
    };
    return await executeWorkspaceOwner(
      {
        binding: target,
        protocol: 1,
        capabilities: new Set([kind]),
        async listBounded(maxEntries, abort) {
          if (kind !== "list" || maxEntries !== boundLimit || leafIdentity !== target.rootIdentity)
            return stale;
          const { canonicalRoot, rootIdentity, revision } = target;
          const requestId = randomUUID();
          const bound = await connection.request(
            {
              type: "scopedListBindRequest",
              value: {
                requestId,
                agentEpoch,
                canonicalRoot,
                rootIdentity,
                bindingDigest,
                revision,
                maxEntries,
              },
            },
            (r) => r.type === "scopedListResponse" && r.value.requestId === requestId,
            abort,
          );
          if (
            bound.type !== "scopedListResponse" ||
            bound.value.requestId !== requestId ||
            bound.value.errorCode ||
            bound.value.bindingDigest !== bindingDigest ||
            bound.value.entries.length ||
            bound.value.truncated ||
            !/^[a-f0-9]{64}$/u.test(bound.value.handle) ||
            !(await current())
          )
            return stale;
          const handle = bound.value.handle;
          const id = randomUUID();
          const reply = await connection.request(
            {
              type: "scopedListRequest",
              value: { requestId: id, handle, bindingDigest, revision },
            },
            (r) => r.type === "scopedListResponse" && r.value.requestId === id,
            abort,
          );
          if (
            reply.type !== "scopedListResponse" ||
            reply.value.requestId !== id ||
            reply.value.errorCode ||
            reply.value.handle !== handle ||
            reply.value.bindingDigest !== bindingDigest ||
            !(await current())
          )
            return stale;
          return { kind: "list", entries: reply.value.entries, truncated: reply.value.truncated };
        },
        async readBounded(limit, abort) {
          if (limit !== maxBytes) return stale;
          const { revision, canonicalRoot, rootIdentity, relativePath } = target;
          const bound = await request(
            connection,
            {
              type: "scopedReadBindRequest",
              value: {
                requestId: randomUUID(),
                agentEpoch,
                canonicalRoot,
                rootIdentity,
                relativePath,
                leafIdentity,
                bindingDigest,
                revision,
                maxBytes,
              },
            },
            abort,
          );
          if (
            !bound ||
            !/^[a-f0-9]{64}$/u.test(bound.handle) ||
            bound.content.length ||
            bound.sha256 ||
            !(await current())
          )
            return stale;
          const read = await request(
            connection,
            {
              type: "scopedReadRequest",
              value: { requestId: randomUUID(), handle: bound.handle, bindingDigest, revision },
            },
            abort,
          );
          if (
            !read ||
            read.handle !== bound.handle ||
            read.content.byteLength > maxBytes ||
            createHash("sha256").update(read.content).digest("hex") !== read.sha256 ||
            !(await current())
          )
            return stale;
          return { kind: "read", bytes: read.content, version: read.sha256 };
        },
      },
      binding,
      operation,
      deadline,
    );
  } catch {
    return { kind: "denied", reason: deadline.aborted ? "cancelled" : "failed" };
  }
}

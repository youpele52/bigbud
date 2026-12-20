import * as Effect from "effect/Effect";
import type { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";

import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Binding, Invocation } from "./WorkspaceTaskAccess.types.ts";
import type { WorkspaceReaderConnection } from "./WorkspaceAgentReader.ts";
import { workspaceOwnerBinding } from "./WorkspaceOwner.lease.ts";
import {
  queryWorkspacePublication,
  supportsWorkspacePublication,
  supportsRetirement,
  validTicket,
} from "./WorkspaceOwner.receipt.ts";

// Derive the lookup token exclusively from immutable server evidence. Nothing
// supplied by a tool can select the ticket or a different destination on replay.
export function publicationId(i: Invocation) {
  const d = i.grant.destination;
  return createHash("sha256")
    .update(
      JSON.stringify([
        "scoped-publication-v1",
        i.backendId,
        i.threadId,
        i.taskId,
        i.revision,
        i.turnId,
        i.sessionEpoch,
        i.handle,
        i.nativeThreadId,
        i.nativeTurnId,
        i.invocationId,
        i.digest,
        i.grant.operation,
        d.id,
        d.owner.executionTargetId,
        d.owner.hostIdentity,
        d.owner.accountIdentity,
        d.owner.bindingRevision,
        d.canonicalRoot,
        d.rootIdentity,
        d.suffix,
      ]),
    )
    .digest("hex");
}

// For copies, the ordered grant digest and publishing checkpoint already bind
// both endpoints and the exact source version. For a direct create, store a
// versioned digest envelope instead of retaining content or another journal.
export function createDigest(argumentDigest: string, bytes: Uint8Array) {
  return `create:v1:${argumentDigest}:${createHash("sha256").update(bytes).digest("hex")}:${bytes.byteLength}`;
}
export function createEvidence(digest: string) {
  const fields = /^create:v1:[0-9a-f]{64}:([0-9a-f]{64}):(0|[1-9]\d{0,5})$/u.exec(digest);
  if (!fields?.[1] || Number(fields[2]) > 524288) return null;
  return { version: fields[1], size: Number(fields[2]) };
}
export function publishingBinding(
  binding: Binding,
  invocation: Invocation,
  access: typeof WorkspaceTaskAccess.Service,
  live: WorkspaceReaderConnection,
): Binding {
  const id = publicationId(invocation);
  if (!supportsRetirement(live.connection)) return { ...binding, publicationId: id };
  return {
    ...binding,
    publicationId: id,
    bindTicket: async (ticket, version, size, signal) => {
      await Effect.runPromise(access.bindTicket(invocation, ticket, version, size), { signal });
    },
  };
}
export type PublicationProof = { version: string; size: number } & (
  | { invocation: Invocation; ticket?: string | undefined; retire?: false }
  | {
      invocation: Pick<Invocation, "grant" | "revision" | "backendId">;
      ticket: string;
      retire: true;
    }
);
export async function lookupPublication(
  proof: PublicationProof,
  current: (id: string) => WorkspaceReaderConnection | undefined,
  signal: AbortSignal,
) {
  const { invocation, version, size } = proof;
  const d = invocation.grant.destination;
  const owner = d.owner;
  const id = owner.executionTargetId;
  const live = current(id);
  if (
    !live ||
    d.scope !== "file" ||
    d.leafIdentity !== null ||
    d.suffix.length !== 1 ||
    owner.backendId !== invocation.backendId ||
    d.revision !== owner.bindingRevision ||
    live.transport !== (id === "local" ? "local" : "remote-agent") ||
    !isDeepStrictEqual({ ...owner, bindingRevision: live.owner.bindingRevision }, live.owner) ||
    !supportsWorkspacePublication(live.connection) ||
    signal.aborted
  )
    return "unknown";
  if (
    !proof.retire &&
    proof.ticket !== undefined &&
    (!validTicket(proof.ticket) ||
      !proof.ticket.startsWith(`v2:${publicationId(proof.invocation)}:`))
  )
    return "unknown";
  const binding = workspaceOwnerBinding(
    d,
    proof.retire ? { revision: invocation.revision, handle: proof.ticket } : proof.invocation,
  );
  const status = await queryWorkspacePublication(
    { connection: live.connection, agentEpoch: live.agentEpoch, binding },
    proof.retire ? proof.ticket : (proof.ticket ?? publicationId(proof.invocation)),
    version,
    size,
    signal,
    proof.retire,
  );
  const after = current(id);
  if (
    signal.aborted ||
    after?.connection !== live.connection ||
    after.agentEpoch !== live.agentEpoch ||
    !isDeepStrictEqual(after.owner, live.owner)
  )
    return "unknown";
  return status;
}

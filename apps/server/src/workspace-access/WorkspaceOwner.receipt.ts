import { createHash, randomUUID } from "node:crypto";
import type { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import type { WorkspaceOwnerBinding } from "./WorkspaceOwner.ts";

export type WorkspacePublicationStatus =
  | "confirmed"
  | "unknown"
  | "denied"
  | "retired"
  | "capacity";
export interface WorkspacePublicationOwner {
  readonly connection: RemoteAgentConnection;
  readonly agentEpoch: string;
  readonly binding: WorkspaceOwnerBinding;
}

export function supportsWorkspacePublication(connection: RemoteAgentConnection) {
  return connection.supportsCapability("workspace.scoped-create", 3);
}

export const supportsRetirement = (connection: RemoteAgentConnection) =>
  connection.supportsCapability("workspace.scoped-create", 4);
export const stageTicket = (id: string, handle: string) =>
  `v2:${id}:${createHash("sha256").update(handle).digest("hex")}`;
export const validTicket = (id: string) => /^v2:[0-9a-f]{64}:[0-9a-f]{64}$/u.test(id);

// The original server-only token incorporates the ordered endpoints, task,
// invocation and snapshot. Never regenerate it using the new transport epoch.
export async function queryWorkspacePublication(
  owner: WorkspacePublicationOwner,
  publicationId: string,
  version: string,
  size: number,
  signal: AbortSignal,
  retire = false,
): Promise<WorkspacePublicationStatus> {
  return exchange(owner, publicationId, version, size, signal, undefined, retire);
}

// Reserve before the final live authorization check. A failed reservation
// still releases the private, unpublished stage through the ordinary cleanup.
export async function bindPublicationStage(
  binding: WorkspaceOwnerBinding,
  handle: string,
  version: string,
  size: number,
  signal: AbortSignal,
) {
  if (!binding.bindTicket) return;
  if (!binding.publicationId || !/^[0-9a-f]{64}$/u.test(handle))
    throw new Error("Missing stage fence");
  await binding.bindTicket(stageTicket(binding.publicationId, handle), version, size, signal);
}

export async function publishWorkspaceStage(
  owner: WorkspacePublicationOwner,
  stage: { handle: string; bindingDigest: string; openRequestId: string },
  version: string,
  size: number,
  signal: AbortSignal,
): Promise<WorkspacePublicationStatus> {
  const { publicationId } = owner.binding;
  if (!publicationId) return "unknown";
  if (owner.binding.bindTicket) {
    if (!supportsRetirement(owner.connection) || !/^[0-9a-f]{64}$/u.test(stage.handle))
      return "unknown";
    const ticket = stageTicket(publicationId, stage.handle);
    return exchange(owner, ticket, version, size, signal, stage);
  }
  return exchange(owner, publicationId, version, size, signal, stage);
}

async function exchange(
  { connection, agentEpoch, binding }: WorkspacePublicationOwner,
  publicationId: string,
  version: string,
  size: number,
  signal: AbortSignal,
  stage?: { handle: string; bindingDigest: string; openRequestId: string },
  retire = false,
): Promise<WorkspacePublicationStatus> {
  const hex = /^[0-9a-f]{64}$/u;
  if (
    (validTicket(publicationId)
      ? !supportsRetirement(connection)
      : retire || !hex.test(publicationId)) ||
    !hex.test(version) ||
    !Number.isSafeInteger(size) ||
    size < 0 ||
    size > 64 * 1024 * 1024 ||
    !agentEpoch ||
    binding.backend === "ssh" ||
    !binding.relativePath ||
    binding.relativePath.includes("/") ||
    /\p{Surrogate}/u.test(binding.relativePath + binding.canonicalRoot) ||
    (binding.publicationId !== undefined &&
      publicationId !== binding.publicationId &&
      !(
        stage &&
        binding.bindTicket &&
        publicationId === stageTicket(binding.publicationId, stage.handle)
      )) ||
    signal.aborted ||
    !supportsWorkspacePublication(connection)
  )
    return "unknown";
  const requestId = randomUUID();
  try {
    const reply = await connection.request(
      {
        type: "scopedPublicationRequest",
        value: {
          requestId,
          agentEpoch,
          publicationId,
          hostId: binding.hostId,
          accountId: binding.accountId,
          canonicalRoot: binding.canonicalRoot,
          rootIdentity: binding.rootIdentity,
          leaf: binding.relativePath,
          revision: binding.revision,
          taskRevision: binding.taskRevision,
          version,
          size,
          action: stage ? "publish" : retire ? "retire" : "status",
          handle: stage?.handle ?? "",
          bindingDigest: stage?.bindingDigest ?? "",
          openRequestId: stage?.openRequestId ?? "",
        },
      },
      (r) => r.type === "scopedPublicationResponse" && r.value.requestId === requestId,
      AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    );
    if (
      reply.type !== "scopedPublicationResponse" ||
      reply.value.requestId !== requestId ||
      reply.value.publicationId !== publicationId ||
      reply.value.version !== version ||
      reply.value.size !== size
    )
      return "unknown";
    const { status } = reply.value;
    if (retire) return status === "retired" ? status : "unknown";
    if (stage && validTicket(publicationId) && status === "capacity") return status;
    return status === "confirmed" || status === "denied" ? status : "unknown";
  } catch {
    return "unknown";
  }
}

export const receiptCapacity = {
  kind: "denied",
  reason: "receipt-capacity",
  message:
    "The file owner has no free publication slots. Nothing was published. Let confirmed receipts settle; never delete the journal or retry an uncertain operation.",
} as const;

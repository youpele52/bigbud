import { createHash, randomUUID } from "node:crypto";
import {
  receiptCapacity,
  bindPublicationStage,
  publishWorkspaceStage,
  supportsWorkspacePublication,
} from "./WorkspaceOwner.receipt.ts";
import { isDeepStrictEqual } from "node:util";
import type { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import type { ScopedCreateFrame } from "../remote-agent/remoteAgentProtocol.scopedCreate.ts";
import type { WorkspaceOwnerBinding, WorkspaceOwnerResult } from "./WorkspaceOwner.ts";

export interface VerifiedCreateOwner {
  readonly connection: RemoteAgentConnection;
  readonly agentEpoch: string;
  readonly binding: WorkspaceOwnerBinding;
  readonly leafIdentity: null;
}

type CreateRequest = Extract<
  ScopedCreateFrame,
  { type: "scopedCreateStageRequest" | "scopedCreatePublishRequest" }
>;
type Release = Extract<ScopedCreateFrame, { type: "scopedCreateReleaseRequest" }>;
type Result = Extract<WorkspaceOwnerResult, { kind: "written" | "denied" | "outcome-unknown" }>;
const stale = { kind: "denied", reason: "stale" } as const;
const unknown = { kind: "outcome-unknown" } as const;
const capability = "workspace.scoped-create";

async function request(
  connection: RemoteAgentConnection,
  frame: CreateRequest,
  signal: AbortSignal,
) {
  const reply = await connection.request(
    frame,
    (r) => r.type === "scopedCreateResponse" && r.value.requestId === frame.value.requestId,
    signal,
  );
  if (reply.type !== "scopedCreateResponse" || reply.value.requestId !== frame.value.requestId)
    return undefined;
  return reply.value;
}

// The stage request ID is known even if the caller cancelled before seeing the
// returned handle. Send only to the same owner, independently of the aborted signal.
async function release(connection: RemoteAgentConnection, value: Release["value"]) {
  const reply = await connection.request(
    { type: "scopedCreateReleaseRequest", value },
    (frame) =>
      frame.type === "scopedCreateReleaseResponse" && frame.value.requestId === value.requestId,
    AbortSignal.timeout(2000),
  );
  if (
    reply.type !== "scopedCreateReleaseResponse" ||
    reply.value.requestId !== value.requestId ||
    reply.value.stageRequestId !== value.stageRequestId ||
    !reply.value.released ||
    reply.value.errorCode
  )
    throw new Error("Unconfirmed scoped stage release");
}

// A revoked task must not leave the private stage pending behind a stalled
// authorization check. This race observes only authorization, never publication.
async function revalidate(
  authorize: (signal: AbortSignal) => Promise<VerifiedCreateOwner | undefined>,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  let abort!: () => void;
  const promise = new Promise<undefined>((resolve) => {
    abort = () => resolve(undefined);
  });
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([authorize(signal), promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

// Only the coordinator can provide the exact approved absent destination. Staging never
// publishes, and a lost publication acknowledgement must never result in a retry.
export async function publishApprovedWorkspaceFile(
  binding: WorkspaceOwnerBinding,
  bytes: Uint8Array,
  authorize: (signal: AbortSignal) => Promise<VerifiedCreateOwner | undefined>,
  signal: AbortSignal,
): Promise<Result> {
  const { canonicalRoot, relativePath: leaf, rootIdentity, revision } = binding;
  if (signal.aborted) return { kind: "denied", reason: "cancelled" };
  if (
    binding.backend === "ssh" ||
    !leaf ||
    leaf.includes("/") ||
    bytes.byteLength > 524288 ||
    revision < 1
  )
    return { kind: "denied", reason: "invalid" };
  const content = new Uint8Array(bytes);
  const sha256 = createHash("sha256").update(content).digest("hex");
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
  let publishing = false;
  try {
    const owner = await authorize(deadline);
    if (
      !owner ||
      owner.leafIdentity !== null ||
      !isDeepStrictEqual(owner.binding, binding) ||
      deadline.aborted
    )
      return stale;
    const { connection, agentEpoch } = owner;
    if (
      !connection.supportsCapability(capability) ||
      !agentEpoch ||
      (binding.publicationId !== undefined &&
        (!/^[0-9a-f]{64}$/u.test(binding.publicationId) ||
          !supportsWorkspacePublication(connection)))
    )
      return { kind: "denied", reason: "unsupported" };
    const bindingDigest = createHash("sha256")
      .update(JSON.stringify([capability, agentEpoch, binding, sha256]))
      .digest("hex");
    const stageRequestId = randomUUID();
    let pending = true;
    let handle = "";
    try {
      const staged = await request(
        connection,
        {
          type: "scopedCreateStageRequest",
          value: {
            requestId: stageRequestId,
            agentEpoch,
            canonicalRoot,
            rootIdentity,
            leaf,
            bindingDigest,
            revision,
            content,
            sha256,
          },
        },
        deadline,
      );
      if (!staged || staged.published) return unknown;
      if (staged.errorCode && !staged.handle) pending = false;
      if (staged.errorCode === "SCOPED_CONFLICT") return { kind: "denied", reason: "conflict" };
      if (staged.errorCode === "SCOPED_UNAVAILABLE")
        return { kind: "denied", reason: "unsupported" };
      if (
        staged.errorCode ||
        staged.bindingDigest !== bindingDigest ||
        staged.sha256 !== sha256 ||
        !/^[a-f0-9]{64}$/u.test(staged.handle)
      )
        return stale;
      handle = staged.handle;
      await bindPublicationStage(binding, handle, sha256, content.length, deadline);
      const next = await revalidate(authorize, deadline);
      if (deadline.aborted) return { kind: "denied", reason: "cancelled" };
      if (
        next?.connection !== connection ||
        next.agentEpoch !== agentEpoch ||
        next.leafIdentity !== null ||
        !isDeepStrictEqual(next.binding, binding) ||
        !connection.supportsCapability(capability)
      )
        return stale;
      publishing = true;
      if (binding.publicationId !== undefined) {
        const status = await publishWorkspaceStage(
          { connection, agentEpoch, binding },
          { handle, bindingDigest, openRequestId: stageRequestId },
          sha256,
          content.length,
          deadline,
        );
        if (status === "capacity") return receiptCapacity;
        if (status === "confirmed") return { kind: "written", version: sha256 };
        return status === "denied" ? { kind: "denied", reason: "conflict" } : unknown;
      }
      const reply = await request(
        connection,
        {
          type: "scopedCreatePublishRequest",
          value: { requestId: randomUUID(), handle: staged.handle, bindingDigest, revision },
        },
        deadline,
      );
      if (!reply) return unknown;
      if (!reply.published && reply.errorCode === "SCOPED_CONFLICT")
        return { kind: "denied", reason: "conflict" };
      if (!reply.published && reply.errorCode === "SCOPED_STALE") return stale;
      if (
        !reply.published ||
        reply.errorCode ||
        reply.handle !== staged.handle ||
        reply.bindingDigest !== bindingDigest ||
        reply.sha256 !== sha256
      )
        return unknown;
      return { kind: "written", version: sha256 };
    } finally {
      if (pending && !publishing)
        await release(connection, {
          requestId: randomUUID(),
          stageRequestId,
          agentEpoch,
          bindingDigest,
          revision,
          sha256,
          handle,
        });
    }
  } catch {
    return publishing
      ? unknown
      : { kind: "denied", reason: deadline.aborted ? "cancelled" : "failed" };
  }
}

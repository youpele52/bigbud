import type { VerifiedReadOwner } from "./WorkspaceOwner.agent.ts";
import type { VerifiedCreateOwner } from "./WorkspaceOwner.create.ts";
import type { WorkspaceOwnerBinding } from "./WorkspaceOwner.ts";
import type { WorkspaceCopyVersion } from "./WorkspaceOwner.copy.ts";
import { createHash, randomUUID } from "node:crypto";
import type { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import type { ScopedCopyFrame } from "../remote-agent/remoteAgentProtocol.scopedCopy.ts";
export type ChannelOptions = {
  role: "read" | "create";
  binding: WorkspaceOwnerBinding;
  authorize: (signal: AbortSignal) => Promise<VerifiedReadOwner | VerifiedCreateOwner | undefined>;
  signal: AbortSignal;
  expected: WorkspaceCopyVersion | undefined;
  stagingId?: string;
};

type Request = Exclude<ScopedCopyFrame, { type: "scopedCopyResponse" }>;
const fail = () => new Error("Unconfirmed scoped copy response.");
export async function request(
  connection: RemoteAgentConnection,
  frame: Request,
  signal: AbortSignal,
) {
  const result = await connection.request(
    frame,
    (r) => r.type === "scopedCopyResponse" && r.value.requestId === frame.value.requestId,
    signal,
  );
  if (result.type !== "scopedCopyResponse" || result.value.requestId !== frame.value.requestId)
    throw fail();
  return result.value;
}

export async function closeCopyChannel(
  connection: RemoteAgentConnection,
  header: { bindingDigest: string; revision: number; agentEpoch: string },
  openRequestId: string,
  handle: string,
) {
  const reply = await request(
    connection,
    {
      type: "scopedCopyStepRequest",
      value: {
        ...header,
        requestId: randomUUID(),
        openRequestId,
        handle,
        action: "close",
        limit: 0,
        offset: 0,
        content: new Uint8Array(),
        digest: "",
      },
    },
    AbortSignal.timeout(2000),
  );
  if (
    !reply.closed ||
    reply.published ||
    reply.errorCode ||
    reply.handle !== handle ||
    reply.bindingDigest !== header.bindingDigest
  )
    throw fail();
}

export function copyBindingDigest(value: {
  role: "read" | "create";
  binding: WorkspaceOwnerBinding;
  agentEpoch: string;
  leafIdentity: string | null;
  expectedVersion: string;
  expectedSize: number;
  stagingId: string | undefined;
  openRequestId: string;
}) {
  const {
    role,
    binding,
    agentEpoch,
    leafIdentity,
    expectedVersion,
    expectedSize,
    stagingId,
    openRequestId,
  } = value;
  return createHash("sha256")
    .update(
      JSON.stringify([
        "scoped-copy",
        role,
        binding,
        agentEpoch,
        leafIdentity,
        expectedVersion,
        expectedSize,
        stagingId,
        openRequestId,
      ]),
    )
    .digest("hex");
}

export function publicationResponse(
  status: import("./WorkspaceOwner.receipt.ts").WorkspacePublicationStatus,
  opened: Awaited<ReturnType<typeof request>>,
  offset: number,
  digest: string,
) {
  if (status === "unknown" || status === "retired") throw fail();
  return {
    ...opened,
    offset,
    digest,
    published: status === "confirmed",
    errorCode:
      status === "denied" ? "SCOPED_CONFLICT" : status === "capacity" ? "SCOPED_CAPACITY" : "",
  };
}

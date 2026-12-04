import { createHash, randomUUID } from "node:crypto";
import { dirname, posix, relative, resolve, sep } from "node:path";

import {
  EXACT_TREE_CLEANUP_CAPABILITY,
  LOCKED_TREE_RECEIVER,
  REMOVE_EXISTING_TREE_STAGE,
  type RemoteAgentTransferFrame,
} from "../remote-agent/remoteAgentProtocol.transfer.ts";
import {
  TRANSFER_CREDIT_WINDOW_BYTES,
  TRANSFER_MAX_ENTRIES,
  TRANSFER_MAX_TOTAL_BYTES,
} from "@bigbud/contracts/transfer/transfer.limits.ts";
import type { TransferAgentLane } from "./transferLane.ts";
import type { ResolvedTransferEndpoint, ResolvedTransferSpec } from "./transferResolvedSpec.ts";

const encoder = new TextEncoder();
const TRANSFER_REQUEST_TIMEOUT_MS = 30_000;
const TRANSFER_SOURCE_SCAN_TIMEOUT_MS = 5 * 60_000;
const transferIdBytes = (id: string) => Buffer.from(id, "hex");
const requestSignal = (signal?: AbortSignal, timeoutMs = TRANSFER_REQUEST_TIMEOUT_MS) => {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
};

export interface LaneSession {
  readonly lane: TransferAgentLane;
  readonly workspaceHandle: string;
  readonly root: string;
  readonly relativePaths: ReadonlyArray<string>;
}

export async function openTransferWorkspace(
  lane: TransferAgentLane,
  endpoint: ResolvedTransferEndpoint,
  transferId: string,
  role: "sender" | "receiver",
  signal?: AbortSignal,
  terminalPlacement = false,
): Promise<LaneSession> {
  const resolved = resolveEndpoint(endpoint, role);
  if (role === "receiver" && terminalPlacement) {
    if (endpoint.kind !== "workspace")
      throw new Error("Terminal staging requires a remote workspace.");
    const scope = createHash("sha256")
      .update(JSON.stringify([endpoint.executionTargetId, endpoint.workspaceRoot]))
      .digest("hex")
      .slice(0, 32);
    return { lane, workspaceHandle: "", root: resolved.root, relativePaths: [scope] };
  }
  const { root, relativePaths } = resolved;
  const workspaceHandle = `xfer-${transferId}-${role}`;
  const requestId = randomUUID();
  const response = await lane.request(
    {
      type: "workspaceOpenRequest",
      value: { requestId, workspaceHandle, root },
    },
    (frame) => frame.type === "workspaceOpenResponse" && frame.value.requestId === requestId,
    requestSignal(signal),
  );
  if (response.type !== "workspaceOpenResponse")
    throw new Error("Invalid workspace open response.");
  if (response.value.workspaceHandle !== workspaceHandle) {
    throw new Error("Workspace open response handle does not match the request.");
  }
  if (!response.value.accepted) {
    throw Object.assign(
      new Error(
        response.value.errorMessage || response.value.errorCode || "Workspace open failed.",
      ),
      { code: response.value.errorCode },
    );
  }
  return { lane, workspaceHandle, root, relativePaths };
}

export function transferReceiverRoot(
  session: LaneSession,
  spec: ResolvedTransferSpec,
  response: Extract<RemoteAgentTransferFrame, { type: "transferOpenResponse" }>,
): string {
  if (spec.placement !== "terminalStaging") {
    // Published entry names are relative to the selected receiver directory, not the workspace.
    return spec.destination.kind === "workspace"
      ? posix.join(session.root, session.relativePaths[0] ?? ".")
      : session.root;
  }
  const root = new TextDecoder("utf-8", { fatal: true }).decode(response.value.stagingRoot);
  const suffix = `/.bigbud/transfers/${session.relativePaths[0]}/${spec.transferId}`;
  if (
    !posix.isAbsolute(root) ||
    posix.normalize(root) !== root ||
    !root.endsWith(suffix) ||
    Array.from(root).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  ) {
    throw new Error("Agent returned an invalid private terminal staging directory.");
  }
  return root;
}

export async function openTransferReceiver(
  session: LaneSession,
  spec: ResolvedTransferSpec,
  resume: boolean,
  signal?: AbortSignal,
): Promise<Extract<RemoteAgentTransferFrame, { type: "transferOpenResponse" }>> {
  const requestId = randomUUID();
  const placement = spec.placement === "terminalStaging" ? 2 : 1;
  const locked = placement === 1 && supportsExactTreeCleanup(session.lane);
  const request: RemoteAgentTransferFrame = {
    type: "transferOpenRequest",
    value: {
      requestId,
      transferId: transferIdBytes(spec.transferId),
      role: locked ? LOCKED_TREE_RECEIVER : 2,
      workspaceHandle: session.workspaceHandle,
      destination: encoder.encode(session.relativePaths[0] ?? "."),
      sources: [],
      placement,
      resume,
      limits: {
        maxEntries: TRANSFER_MAX_ENTRIES,
        maxTotalBytes: TRANSFER_MAX_TOTAL_BYTES,
        creditBytes: TRANSFER_CREDIT_WINDOW_BYTES,
      },
    },
  };
  const response = await session.lane.request(
    request,
    (frame) => frame.type === "transferOpenResponse" && frame.value.requestId === requestId,
    requestSignal(signal),
  );
  if (response.type !== "transferOpenResponse")
    throw new Error("Invalid transfer receiver response.");
  assertOpenSucceeded(response, transferIdBytes(spec.transferId));
  return response;
}

function supportsExactTreeCleanup(lane: TransferAgentLane) {
  return lane.hello.capabilities.some(
    (capability) => capability.name === EXACT_TREE_CLEANUP_CAPABILITY && capability.major === 1,
  );
}

export async function removeExistingTreeStage(
  session: LaneSession,
  transferId: string,
): Promise<boolean> {
  if (!supportsExactTreeCleanup(session.lane)) return false;
  const requestId = randomUUID();
  const id = transferIdBytes(transferId);
  const response = await session.lane.request(
    {
      type: "transferOpenRequest",
      value: {
        requestId,
        transferId: id,
        role: REMOVE_EXISTING_TREE_STAGE,
        placement: 1,
        workspaceHandle: session.workspaceHandle,
        destination: encoder.encode(session.relativePaths[0] ?? "."),
        sources: [],
        resume: false,
      },
    },
    (frame) => frame.type === "transferOpenResponse" && frame.value.requestId === requestId,
    requestSignal(),
  );
  return (
    response.type === "transferOpenResponse" &&
    !response.value.errorCode &&
    Buffer.from(response.value.transferId).equals(id)
  );
}

export async function openTransferSender(
  session: LaneSession,
  spec: ResolvedTransferSpec,
  receiverResponse: RemoteAgentTransferFrame,
  resume: boolean,
  signal?: AbortSignal,
): Promise<RemoteAgentTransferFrame> {
  if (receiverResponse.type !== "transferOpenResponse") throw new Error("Receiver is not open.");
  if (!Buffer.from(receiverResponse.value.transferId).equals(transferIdBytes(spec.transferId))) {
    throw new Error("Receiver transfer ID does not match the source request.");
  }
  const requestId = randomUUID();
  const request: RemoteAgentTransferFrame = {
    type: "transferOpenRequest",
    value: {
      requestId,
      transferId: transferIdBytes(spec.transferId),
      role: 1,
      workspaceHandle: session.workspaceHandle,
      destination: new Uint8Array(),
      sources: session.relativePaths.map((path) => encoder.encode(path)),
      placement: 1,
      resume,
      limits: {
        maxEntries: TRANSFER_MAX_ENTRIES,
        maxTotalBytes: TRANSFER_MAX_TOTAL_BYTES,
        creditBytes: TRANSFER_CREDIT_WINDOW_BYTES,
      },
    },
  };
  const response = await session.lane.request(
    request,
    (frame) => frame.type === "transferOpenResponse" && frame.value.requestId === requestId,
    requestSignal(signal, TRANSFER_SOURCE_SCAN_TIMEOUT_MS),
  );
  if (response.type !== "transferOpenResponse")
    throw new Error("Invalid transfer sender response.");
  assertOpenSucceeded(response, transferIdBytes(spec.transferId));
  return response;
}

export function resolveEndpoint(
  endpoint: ResolvedTransferEndpoint,
  role: "sender" | "receiver",
): { readonly root: string; readonly relativePaths: ReadonlyArray<string> } {
  if (endpoint.kind === "workspace") {
    return { root: endpoint.workspaceRoot, relativePaths: endpoint.relativePaths };
  }
  if (role === "receiver") {
    return { root: resolve(endpoint.paths[0]!), relativePaths: [""] };
  }
  const paths = endpoint.paths;
  const root = commonParent(paths);
  return {
    root,
    relativePaths: paths.map((path) => relative(root, path).split(sep).join("/")),
  };
}

function commonParent(paths: ReadonlyArray<string>): string {
  let root = dirname(paths[0]!);
  for (const path of paths.slice(1)) {
    while (path !== root && !path.startsWith(`${root}${sep}`)) {
      const parent = dirname(root);
      if (parent === root) return "/";
      root = parent;
    }
  }
  return root;
}

function assertOpenSucceeded(
  response: Extract<RemoteAgentTransferFrame, { type: "transferOpenResponse" }>,
  expectedTransferId: Uint8Array,
) {
  if (!Buffer.from(response.value.transferId).equals(Buffer.from(expectedTransferId))) {
    throw new Error("Transfer open response ID does not match the request.");
  }
  if (response.value.errorCode) {
    throw Object.assign(new Error(response.value.errorMessage || response.value.errorCode), {
      code: response.value.errorCode,
    });
  }
}

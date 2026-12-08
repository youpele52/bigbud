import { randomUUID } from "node:crypto";
import type { RemoteAgentTransferFrame } from "../remote-agent/remoteAgentProtocol.transfer.ts";
import type { TransferAgentLane } from "./transferLane.ts";
import type { TransferExecutionLanes } from "./transferExecution.ts";

const TRANSFER_REQUEST_TIMEOUT_MS = 30_000;
const TRANSFER_COMMIT_TIMEOUT_MS = 5 * 60_000;
const requestTimeout = (timeoutMs = TRANSFER_REQUEST_TIMEOUT_MS) => AbortSignal.timeout(timeoutMs);
const matchesTransferId = (actual: Uint8Array, expected: Uint8Array) =>
  Buffer.from(actual).equals(Buffer.from(expected));

/** Pause both roles before releasing their dedicated lane processes. */
export async function pauseExecution(lanes: TransferExecutionLanes): Promise<void> {
  await Promise.allSettled([
    requestControl(lanes.receiver, lanes.transferId, 1),
    requestControl(lanes.sender, lanes.transferId, 1),
  ]);
  lanes.abort.abort(new Error("Transfer paused by user."));
  await Promise.allSettled([lanes.receiver.close(), lanes.sender.close()]);
}

/** Cancel receiver first so only the hidden stage is removed; sender cleanup is best effort. */
export async function cancelExecution(lanes: TransferExecutionLanes): Promise<boolean> {
  try {
    const response = await requestControl(lanes.receiver, lanes.transferId, 4);
    if (response.value.errorCode) return false;
    await requestControl(lanes.sender, lanes.transferId, 4).catch(() => undefined);
    return true;
  } catch {
    return false;
  } finally {
    lanes.abort.abort(new Error("Transfer cancelled by user."));
    await Promise.allSettled([lanes.receiver.close(), lanes.sender.close()]);
  }
}

export async function requestStatus(receiver: TransferAgentLane, transferId: Uint8Array) {
  const requestId = randomUUID();
  const frame: RemoteAgentTransferFrame = {
    type: "transferStatusRequest",
    value: { requestId, transferId },
  };
  const response = await receiver.request(
    frame,
    (candidate) =>
      candidate.type === "transferStatusResponse" && candidate.value.requestId === requestId,
    requestTimeout(),
  );
  if (response.type !== "transferStatusResponse")
    throw new Error("Invalid transfer status response.");
  if (!matchesTransferId(response.value.transferId, transferId)) {
    throw new Error("Transfer status response ID does not match the request.");
  }
  return response;
}

export async function requestControl(
  lane: TransferAgentLane,
  transferId: Uint8Array,
  action: number,
): Promise<Extract<RemoteAgentTransferFrame, { type: "transferControlResponse" }>> {
  const requestId = randomUUID();
  const frame: RemoteAgentTransferFrame = {
    type: "transferControlRequest",
    value: { requestId, transferId, action },
  };
  const response = await lane.request(
    frame,
    (candidate) =>
      candidate.type === "transferControlResponse" && candidate.value.requestId === requestId,
    requestTimeout(action === 3 ? TRANSFER_COMMIT_TIMEOUT_MS : TRANSFER_REQUEST_TIMEOUT_MS),
  );
  if (response.type !== "transferControlResponse")
    throw new Error("Invalid transfer control response.");
  if (!matchesTransferId(response.value.transferId, transferId)) {
    throw new Error("Transfer control response ID does not match the request.");
  }
  return response;
}

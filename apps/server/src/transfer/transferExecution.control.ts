import { requestControl, type TransferExecutionLanes } from "./transferExecution.ts";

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

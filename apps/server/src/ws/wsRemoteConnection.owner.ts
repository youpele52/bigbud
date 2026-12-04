import { isRemoteAgentExecutionTarget } from "../remote-agent/remoteAgentDefault.ts";
import { transitionProductionTarget } from "../ssh/sshOwnerProductionPicker.ts";
import { SshOwnerTargetRefusal } from "../ssh/sshOwnerProductionTargets.ts";

/**
 * The Rust SSH owner's side of a user Disconnect/Connect. The owner keeps its own durable
 * disconnect for a direct SSH target and refuses all network work for it (`targetDisconnected`)
 * until a Connect is committed, so both actions must reach it, not only the server's flag.
 * Remote-agent targets never send the owner a transition: their PTYs run on the host.
 *
 * @module wsRemoteConnection.owner
 */

/** Owner Disconnect for a direct SSH target: closes its owner-held master. */
export async function disconnectProductionOwnerTarget(executionTargetId: string): Promise<void> {
  await transitionProductionTarget(executionTargetId, "disconnect");
}

/**
 * No live owner, or a target the owner cannot resolve, holds no owner-side disconnect to
 * reopen. The table the Connect then clears is what a later owner hydrates from.
 */
function holdsNothingToReopen(error: unknown): boolean {
  if (error instanceof SshOwnerTargetRefusal) return true;
  return (error as { readonly code?: unknown } | null)?.code === "ownerUnavailable";
}

/** Owner Connect for a user-disconnected direct SSH target; rejects if the owner refused it. */
export async function reopenProductionOwnerTarget(executionTargetId: string): Promise<void> {
  if (isRemoteAgentExecutionTarget(executionTargetId)) return;
  try {
    await transitionProductionTarget(executionTargetId, "connect");
  } catch (error) {
    if (!holdsNothingToReopen(error)) throw error;
  }
}

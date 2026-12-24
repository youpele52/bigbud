import type { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import type { RemoteAgentOwner } from "../remote-agent/remoteAgentOwners.ts";
import { listConnectedPtys } from "../remote-agent/remoteAgentPtyInventory.ts";

export const HELPER_CONNECTION_PREFIX = "terminal-helper:v1:";
export const isHelperOwner = (owner: Pick<RemoteAgentOwner, "connectionId">) =>
  owner.connectionId?.startsWith(HELPER_CONNECTION_PREFIX) === true;

export async function inspectHelperOwner(
  connection: RemoteAgentConnection,
  owner: RemoteAgentOwner,
  signal?: AbortSignal,
) {
  if (
    !isHelperOwner(owner) ||
    owner.runtime.origin !== "managed" ||
    connection.agentEpoch !== owner.epoch ||
    !connection.supportsCapability("terminal.workspace-bind")
  )
    throw new Error("Terminal helper identity changed.");
  const deadline = AbortSignal.timeout(5000);
  const inventory = await listConnectedPtys(
    connection,
    owner.epoch,
    signal ? AbortSignal.any([signal, deadline]) : deadline,
  );
  const item = inventory.find((entry) => entry.ptyId === owner.resourceId);
  if (
    !item ||
    item.lost ||
    (owner.helperPid !== undefined && owner.helperPid !== item.pid) ||
    Buffer.from(item.requestDigest).toString("hex") !== owner.digest
  )
    throw new Error("The terminal helper cannot confirm the original shell.");
  return item;
}

export async function verifiedHelperPid(
  connection: RemoteAgentConnection,
  owner: RemoteAgentOwner,
  signal?: AbortSignal,
) {
  const item = await inspectHelperOwner(connection, owner, signal);
  if (item.state !== "running" || !item.lifecycleManaged || !item.pid || item.verifiedExit)
    throw new Error("The original terminal is not running. No replacement was launched.");
  return item.pid;
}

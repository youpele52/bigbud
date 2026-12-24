import type { PtyQuitTarget } from "../terminal/Services/PTY.ts";
import type { RemoteAgentConnection } from "./remoteAgentConnection.ts";
import { listConnectedPtys } from "./remoteAgentPtyInventory.ts";
import { closeRemotePty } from "./remoteAgentPtyClient.request.ts";
import { REMOTE_AGENT_TERMINAL_LIFECYCLE_CAPABILITY } from "./remoteAgentProtocol.ptyLifecycle.ts";

type Connection = Pick<RemoteAgentConnection, "request" | "supportsCapability"> &
  Partial<Pick<RemoteAgentConnection, "agentEpoch">>;

/** A shared supervisor has no owner-scoped close-all. Only the application's reserved UUIDs
 * with matching create receipts are candidates; inventory never contributes new targets. */
export async function closeOwnedRemotePtys(
  connection: Connection,
  targets: ReadonlyArray<PtyQuitTarget>,
  signal = AbortSignal.timeout(3_000),
) {
  if (
    !connection.supportsCapability(REMOTE_AGENT_TERMINAL_LIFECYCLE_CAPABILITY) ||
    !connection.supportsCapability("terminal.pty-inventory") ||
    targets.length === 0
  ) {
    return { closed: 0, incomplete: true };
  }
  // Reservation order says nothing about the live supervisor. Both inventory reads must
  // independently match this transport's admitted hello, even when only kept rows remain.
  const epoch = connection.agentEpoch;
  if (!epoch) throw new Error("Unverified terminal supervisor epoch.");
  let incomplete = false;
  const owners = new Map<string, PtyQuitTarget>();
  for (const target of targets) {
    if (target.epoch !== epoch) {
      incomplete = true;
      continue;
    }
    const { resourceId, digest } = target;
    const previous = owners.get(resourceId);
    if (
      !resourceId ||
      !/^[a-f0-9]{64}$/.test(digest) ||
      (previous && previous.digest !== digest) ||
      (previous?.pid && target.pid && previous.pid !== target.pid)
    ) {
      throw new Error("Unverified terminal quit identity.");
    }
    if (!previous || target.pid) owners.set(resourceId, target);
  }
  if (!owners.size) return { closed: 0, incomplete: true };
  const list = async () =>
    new Map(
      (await listConnectedPtys(connection, epoch, signal)).map((entry) => [entry.ptyId, entry]),
    );
  const inventory = await list();
  const selected: string[] = [];
  for (const [id, { digest, pid }] of owners) {
    const entry = inventory.get(id);
    if (!entry || entry.lost || Buffer.from(entry.requestDigest).toString("hex") !== digest) {
      incomplete = true;
      continue;
    }
    if (entry.verifiedExit) continue;
    if (
      !entry.lifecycleManaged ||
      entry.state !== "running" ||
      !entry.pid ||
      (pid !== undefined && entry.pid !== pid)
    ) {
      incomplete = true;
      continue;
    }
    selected.push(id);
  }
  if (!selected.length) return { closed: 0, incomplete };
  // Bounded by inventory (64 PTYs). Pin the connection across both observations and dispatch.
  signal.throwIfAborted();
  await Promise.allSettled(selected.map((id) => closeRemotePty(connection, id, true, signal)));
  const after = await list();
  let closed = 0;
  for (const id of selected) {
    const entry = after.get(id);
    if (
      entry?.verifiedExit &&
      !entry.lost &&
      entry.pid === inventory.get(id)?.pid &&
      Buffer.from(entry.requestDigest).toString("hex") === owners.get(id)?.digest
    )
      closed++;
    else incomplete = true;
  }
  return { closed, incomplete };
}

import { isDeepStrictEqual } from "node:util";
import type { WorkspaceDestinationOwner } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import * as Effect from "effect/Effect";
import type { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import {
  makeWorkspaceOwnerReadLease,
  makeWorkspaceOwnerDirectoryLease,
  makeWorkspaceOwnerCreateLease,
} from "./WorkspaceOwner.lease.ts";
import type { Grant, Binding } from "./WorkspaceTaskAccess.types.ts";
import type { WorkspaceOwnerBinding } from "./WorkspaceOwner.ts";
import type { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";

/** A dedicated connection attested by its transport owner. Never accept these fields from a tool. */
export interface WorkspaceReaderConnection {
  readonly owner: WorkspaceDestinationOwner;
  readonly transport: "local" | "remote-agent";
  readonly connection: RemoteAgentConnection;
  readonly agentEpoch: string;
}

/** Recheck task and connection before bind, consumption and delivery. A connection
 * disappearing must not trigger reconnection, alias resolution or a local fallback. */
export function makeWorkspaceAgentReader(
  access: typeof WorkspaceTaskAccess.Service,
  current: (executionTargetId: string) => WorkspaceReaderConnection | undefined,
) {
  const authorize = async (
    grant: Grant,
    task: Binding,
    signal: AbortSignal,
    binding: WorkspaceOwnerBinding,
  ) => {
    const { owner } = grant.destination;
    if (signal.aborted) return;
    await Effect.runPromise(access.authorize(task, grant));
    const live = current(owner.executionTargetId);
    if (
      signal.aborted ||
      !live ||
      !isDeepStrictEqual(live.owner, owner) ||
      live.transport !== binding.backend
    )
      return;
    return { connection: live.connection, agentEpoch: live.agentEpoch, binding };
  };
  const authorizeRead: Parameters<typeof makeWorkspaceOwnerReadLease>[0] = async (
    grant,
    task,
    signal,
    binding,
  ) => {
    const live = await authorize(grant, task, signal, binding);
    const leafIdentity = grant.destination.leafIdentity;
    return live && leafIdentity ? { ...live, leafIdentity } : undefined;
  };
  const read = makeWorkspaceOwnerReadLease(authorizeRead);
  const list = makeWorkspaceOwnerDirectoryLease(authorizeRead);
  const create = makeWorkspaceOwnerCreateLease(async (grant, task, signal, binding) => {
    const live = await authorize(grant, task, signal, binding);
    return live && grant.destination.leafIdentity === null
      ? { ...live, leafIdentity: null }
      : undefined;
  });
  return (...args: Parameters<typeof read>) =>
    (args[0].operation === "create" ? create : args[0].operation === "list" ? list : read)(...args);
}

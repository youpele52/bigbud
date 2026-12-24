import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import { supportsWorkspaceCopy } from "../workspace-access/WorkspaceOwner.copy.ts";
import type { WorkspaceReaderConnection } from "../workspace-access/WorkspaceAgentReader.ts";
import type { WorkspaceDestinationSelection } from "../workspace-access/WorkspaceDestination.references.ts";
import type { WorkspaceDestinationResolver } from "../workspace-access/WorkspaceDestinationResolver.ts";
import {
  makeWorkspaceOwnerCreateLease,
  makeWorkspaceOwnerReadLease,
} from "../workspace-access/WorkspaceOwner.lease.ts";
import { executeWorkspaceOwner } from "../workspace-access/WorkspaceOwner.ts";
import type { WorkspaceTaskAccess } from "../workspace-access/WorkspaceTaskAccess.ts";
import type { Binding, Grant } from "../workspace-access/WorkspaceTaskAccess.types.ts";

export interface WorkspaceCopyOwners {
  readonly access: typeof WorkspaceTaskAccess.Service;
  readonly resolver: Pick<typeof WorkspaceDestinationResolver.Service, "revalidate">;
  readonly current: (executionTargetId: string) => WorkspaceReaderConnection | undefined;
}

export interface WorkspaceCopyInput {
  readonly transferId: string;
  readonly source: WorkspaceDestinationSelection;
  readonly destination: WorkspaceDestinationSelection;
  readonly resumeFrom?: import("./WorkspaceTransfer.journal.ts").WorkspaceCopyCheckpoint;
  readonly operation?: "copy";
  readonly overwrite?: "create";
}

// Snapshot the authenticated connections, not just their aliases. Never reconnect midway.
export function scopedCopyOwners(
  input: WorkspaceCopyInput,
  binding: Binding,
  services: WorkspaceCopyOwners,
  grants: readonly [Grant, Grant],
  signal: AbortSignal,
) {
  const { source, destination } = input;
  const { current, resolver, access } = services;
  const pin = (selection: WorkspaceDestinationSelection, capability: string) => {
    const { owner } = selection.destination;
    function live() {
      const target = current(owner.executionTargetId);
      if (
        !target ||
        !isDeepStrictEqual(target.owner, owner) ||
        !target.agentEpoch ||
        target.transport !== (owner.executionTargetId === "local" ? "local" : "remote-agent") ||
        !target.connection.supportsCapability(capability)
      )
        throw new Error("Unqualified workspace copy owner.");
      return target;
    }
    const { connection, agentEpoch } = live();
    return () => {
      const next = live();
      if (next.connection !== connection || next.agentEpoch !== agentEpoch)
        throw new Error("Workspace copy owner changed.");
      return { connection, agentEpoch };
    };
  };
  const reader = pin(source, "workspace.scoped-read");
  const creator = pin(destination, "workspace.scoped-create");
  const verify = async (abort: AbortSignal) => {
    abort.throwIfAborted();
    for (const selection of [source, destination]) {
      const result = await Effect.runPromise(
        resolver.revalidate(selection.request, selection.destination),
        { signal: abort },
      );
      if (
        result.status !== "resolved" ||
        !isDeepStrictEqual(result.destination, selection.destination)
      )
        throw new Error("Workspace copy destination changed.");
    }
    for (const grant of grants)
      await Effect.runPromise(access.authorize(binding, grant), { signal: abort });
    abort.throwIfAborted();
    reader();
    creator();
  };
  // Translate to owner-local operations only inside the lease. Neither a standalone
  // inspect nor a standalone create grant is admitted to WorkspaceTaskAccess.
  const withRead = makeWorkspaceOwnerReadLease(async (_grant, _task, abort, expected) => {
    await verify(abort);
    const leafIdentity = source.destination.leafIdentity;
    return leafIdentity ? { ...reader(), binding: expected, leafIdentity } : undefined;
  });
  const read = (abort: AbortSignal) =>
    withRead({ destination: source.destination, operation: "inspect" }, binding, abort, (lease) =>
      executeWorkspaceOwner(lease, lease.binding, { kind: "read", maxBytes: 512 * 1024 }, abort),
    );
  return {
    reader,
    creator,
    verify,
    streaming:
      supportsWorkspaceCopy(reader().connection, "read") &&
      supportsWorkspaceCopy(creator().connection, "create"),
    async snapshot() {
      const result = await read(signal);
      if (result.kind !== "read") throw new Error("Workspace copy source unavailable.");
      return result;
    },
    async publish(bytes: Uint8Array, version: string, onVerifiedStage: () => void) {
      let staged = false;
      const withCreate = makeWorkspaceOwnerCreateLease(async (_grant, _task, abort, expected) => {
        // The second authorization is after Rust staging but before exclusive publication.
        // A fresh descriptor read also detects an in-place edit with an unchanged inode.
        if (staged) {
          abort.throwIfAborted();
          onVerifiedStage();
          const observed = await read(abort);
          if (observed.kind !== "read" || observed.version !== version) return undefined;
        }
        await verify(abort);
        staged = true;
        return { ...creator(), binding: expected, leafIdentity: null };
      });
      return withCreate(
        { destination: destination.destination, operation: "create" },
        binding,
        signal,
        (lease) => executeWorkspaceOwner(lease, lease.binding, { kind: "create", bytes }, signal),
      );
    },
  };
}

import { lookupPublication, type PublicationProof } from "./WorkspacePublication.ts";
import { randomInt } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  WorkspaceDestinationMetadata,
  type WorkspaceDestinationOwner,
} from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import { Context, Effect, Schema } from "effect";
import type { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import type { RemoteAgentConnectionBindings } from "../remote-agent/remoteAgentOwners.ts";
import type { WorkspaceReaderConnection } from "./WorkspaceAgentReader.ts";
import { makeWorkspaceRemoteChildren, type OpenWorkspaceChild } from "./WorkspaceRemoteChildren.ts";
import { openWorkspaceChild } from "./WorkspaceRemoteOpen.ts";
import type {
  WorkspaceDestinationProbe,
  WorkspaceDestinationInspector,
} from "./WorkspaceDestination.local.ts";
import { matchesDestinationPath } from "./WorkspaceDestination.paths.ts";
import { isWorkspaceAccountIdentity } from "./WorkspaceAccountIdentity.ts";
import {
  installedWorkspacePool,
  makeWorkspaceRemoteLease,
  type WorkspaceRemoteLease,
  type WorkspaceRemotePool,
} from "./WorkspaceRemoteLease.ts";
import type {
  SavedWorkspaceTarget,
  WorkspaceRemoteFailure,
  WorkspaceRemoteSelector,
} from "./WorkspaceRemoteTargets.ts";

export type RemoteIdentity = Pick<
  WorkspaceDestinationOwner,
  "hostIdentity" | "accountIdentity" | "platform"
>;
export interface WorkspaceRemoteMetadata {
  readonly identity: (
    lease: WorkspaceRemoteLease,
  ) => Effect.Effect<RemoteIdentity, WorkspaceRemoteFailure>;
  readonly inspect: (
    lease: WorkspaceRemoteLease,
    probe: WorkspaceDestinationProbe,
  ) => Effect.Effect<WorkspaceDestinationMetadata, WorkspaceRemoteFailure>;
}
export class WorkspaceRemoteMetadataService extends Context.Service<
  WorkspaceRemoteMetadataService,
  WorkspaceRemoteMetadata
>()("@bigbud/server/workspace-access/WorkspaceRemoteChannel/WorkspaceRemoteMetadataService") {}

interface Input {
  readonly backendId: string;
  readonly saved: SavedWorkspaceTarget;
  readonly bindings: Pick<RemoteAgentConnectionBindings, "getBinding">;
  readonly metadata: WorkspaceRemoteMetadata;
  readonly poolFor?: (target: string) => WorkspaceRemotePool | undefined;
  readonly openChild?: OpenWorkspaceChild;
}
interface Proof {
  readonly owner: WorkspaceDestinationOwner;
  readonly lease: WorkspaceRemoteLease;
  readonly inspected: boolean;
}

/** An authenticated transport is not a grant. Only expose the connection to the existing
 * scoped dispatcher after validating owner metadata on this very connection. */
export function makeWorkspaceRemoteChannel({
  backendId,
  saved,
  bindings,
  metadata,
  poolFor = installedWorkspacePool,
  openChild = openWorkspaceChild,
}: Input) {
  const children = makeWorkspaceRemoteChildren(openChild);
  const capture = makeWorkspaceRemoteLease(bindings, poolFor);
  const proofs = new WeakMap<RemoteAgentConnection, Proof>();
  const denied = Effect.fail("untrusted" as const);
  const active = (target: string) => {
    const connection = children.current(target)?.connection;
    if (!connection) return;
    const proof = proofs.get(connection);
    if (proof?.owner.executionTargetId === target && proof.lease.current()) return proof;
  };
  const currentRemote = (target: string): WorkspaceReaderConnection | undefined => {
    const proof = active(target);
    if (!proof?.inspected) return;
    const { agentEpoch, connection } = proof.lease;
    return { agentEpoch, connection, transport: "remote-agent", owner: proof.owner };
  };

  const lookupRemote = Effect.fn("WorkspaceRemoteChannel.lookupRemote")(function* (
    selector: WorkspaceRemoteSelector,
  ) {
    const target = yield* saved(selector);
    const previous = active(target);
    const invalidate = () =>
      Effect.sync(() => {
        if (previous && proofs.get(previous.lease.connection)?.owner === previous.owner)
          proofs.delete(previous.lease.connection);
      });
    const parent = yield* capture(target).pipe(Effect.tapError(invalidate));
    if ((yield* saved(selector)) !== target) return yield* denied;
    yield* parent.check().pipe(Effect.tapError(invalidate));
    const lease = yield* children.acquire(target, parent).pipe(Effect.tapError(invalidate));
    const identity = yield* metadata.identity(lease).pipe(Effect.tapError(invalidate));
    if (
      identity.platform !== (lease.platform ?? "linux") ||
      !/^machine-v1:[0-9a-f]{64}$/.test(identity.hostIdentity) ||
      !isWorkspaceAccountIdentity(identity.platform, identity.accountIdentity)
    ) {
      proofs.delete(lease.connection);
      return yield* denied;
    }
    yield* lease.check().pipe(Effect.tapError(invalidate));
    const prior = proofs.get(lease.connection);
    if (prior) {
      if (
        prior.lease.connectionId !== lease.connectionId ||
        prior.lease.agentEpoch !== lease.agentEpoch ||
        prior.owner.executionTargetId !== target ||
        !prior.lease.current() ||
        prior.owner.hostIdentity !== identity.hostIdentity ||
        prior.owner.accountIdentity !== identity.accountIdentity
      ) {
        proofs.delete(lease.connection);
        return yield* denied;
      }
      return [prior.owner];
    }
    const owner: WorkspaceDestinationOwner = Object.freeze({
      backendId,
      executionTargetId: target,
      platform: identity.platform,
      hostIdentity: identity.hostIdentity,
      accountIdentity: identity.accountIdentity,
      bindingRevision: randomInt(1, 2 ** 48 - 1),
    });
    proofs.set(lease.connection, { owner, lease, inspected: false });
    return [owner];
  });

  const inspectRemote: WorkspaceDestinationInspector = Effect.fn(
    "WorkspaceRemoteChannel.inspectRemote",
  )(function* (probe) {
    const { owner } = probe;
    const selector = { executionTargetId: owner.executionTargetId };
    const target = yield* saved(selector);
    const proof = active(target);
    if (!proof || !isDeepStrictEqual(proof.owner, owner)) return yield* denied;
    const { lease } = proof;
    yield* lease.check();
    const data = yield* metadata.inspect(lease, probe);
    if (
      !Schema.is(WorkspaceDestinationMetadata)(data) ||
      !isDeepStrictEqual(owner, data.owner) ||
      data.scope !== probe.scope ||
      !matchesDestinationPath(data, probe.path)
    )
      return yield* denied;
    if ((yield* saved(selector)) !== target) return yield* denied;
    yield* lease.check();
    if (active(target)?.owner !== proof.owner) return yield* denied;
    proofs.set(lease.connection, { ...proof, inspected: true });
    return data;
  });
  // Catalog discovery checks local records only. Do not send an identity probe to every host.
  const remoteCandidate = Effect.fn("WorkspaceRemoteChannel.candidate")(function* (
    executionTargetId: string,
  ) {
    const target = yield* saved({ executionTargetId });
    yield* capture(target);
    return "available" as const;
  });
  // Status checks may reuse authenticated metadata-only channels. They never
  // expose that connection to file dispatch and cannot provision a missing host.
  const publicationStatus = Effect.fn("WorkspaceRemoteChannel.publicationStatus")(function* (
    proof: PublicationProof,
  ) {
    const executionTargetId = proof.invocation.grant.destination.owner.executionTargetId;
    const pinned = active(executionTargetId);
    if (!pinned || (yield* saved({ executionTargetId })) !== executionTargetId)
      return "unknown" as const;
    const current = (id: string) =>
      id === executionTargetId && active(id) === pinned
        ? {
            owner: pinned.owner,
            connection: pinned.lease.connection,
            agentEpoch: pinned.lease.agentEpoch,
            transport: "remote-agent" as const,
          }
        : undefined;
    yield* pinned.lease.check();
    const answer = yield* Effect.promise((signal) => lookupPublication(proof, current, signal));
    yield* pinned.lease.check();
    if ((yield* saved({ executionTargetId })) !== executionTargetId || !current(executionTargetId))
      return "unknown" as const;
    return answer;
  });
  return {
    currentRemote,
    publicationStatus,
    lookupRemote,
    inspectRemote,
    remoteCandidate,
    close: children.close,
  };
}

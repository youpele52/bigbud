import { profiles, requestedFocus } from "./peerInspection.profile.ts";
import { PeerReviewFile } from "@bigbud/contracts/server/remotePeer.inspection.ts";
import * as Schema from "effect/Schema";
import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Effect, Option } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { ProjectId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { WorkspaceDestination } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import { stableThreadToolId } from "../orchestration-tools/ThreadOrchestrationTools.origins.ts";
import type { OrchestrationEventStoreShape } from "../persistence/Services/OrchestrationEventStore.ts";
import type { PeerGrantRepositoryShape } from "../persistence/Services/PeerGrants.ts";
import type { PeerPairingRepositoryShape } from "../persistence/Services/PeerPairings.ts";
import type { ProjectionProjectRepositoryShape } from "../persistence/Services/ProjectionProjects.ts";
import type { WorkspaceReaderConnection } from "../workspace-access/WorkspaceAgentReader.ts";
import { destinationPath } from "../workspace-access/WorkspaceDestination.paths.ts";
import { workspaceRemoteMetadata } from "../workspace-access/WorkspaceRemoteMetadata.ts";
import { sameRenewableGrant } from "../workspace-access/WorkspaceContinuity.ts";
import type { WorkspaceTaskAccess } from "../workspace-access/WorkspaceTaskAccess.ts";
import { workspaceUserSegments } from "../workspace-access/WorkspaceTaskIntent.provenance.ts";
import { interpretWorkspaceRequest } from "../workspace-access/WorkspaceTaskIntent.ts";
import { sshHostKeyFingerprint } from "./peerCoordinator.transport.ts";
import { evaluatePeerGrant } from "./peerPermission.narrowing.ts";

// Private qualification port, not a wire request. These are endpoint facts
// supplied independently of the caller and never passed through tool arguments.
export interface ScopedPair {
  readonly coordinator: {
    readonly authorityId: string;
    readonly backendId: string;
    readonly threadId: ThreadId;
    readonly sql: SqlClient.SqlClient;
    readonly access: typeof WorkspaceTaskAccess.Service;
    readonly pairings: Pick<PeerPairingRepositoryShape, "list" | "get">;
    readonly events: Pick<OrchestrationEventStoreShape, "readThreadRecentUserTurnEvents">;
  };
  readonly worker: {
    readonly authorityId: string;
    readonly backendId: string;
    readonly projectId: ProjectId;
    readonly projects: Pick<ProjectionProjectRepositoryShape, "getById">;
    readonly grants: Pick<PeerGrantRepositoryShape, "get">;
    readonly current: () => WorkspaceReaderConnection | undefined;
  };
  readonly channel: {
    readonly coordinatorAuthorityId: string;
    readonly coordinatorKeyFingerprint: string;
    readonly workerAuthorityId: string;
    readonly hostKeyFingerprint: string;
    readonly signal: AbortSignal;
  };
  readonly now: () => number;
}

export const denied = Effect.fail(new Error("Scoped peer inspection unavailable"));
const lifetimeMs = 60_000;

// Read the actual server event pair, not a peer prompt, attachment or invocation.
export const inspectionIntent = Effect.fn("peerScopedInspection.intent")(function* (
  deps: Pick<ScopedPair, "coordinator">,
  explicitPeer = false,
) {
  const { threadId, sql, events } = deps.coordinator;
  if (!events.readThreadRecentUserTurnEvents) return yield* denied;
  const [caller] = yield* sql<{
    projectId: string;
  }>`SELECT project_id AS projectId FROM projection_threads
    WHERE thread_id=${threadId} AND parent_thread_id IS NULL AND purpose='standard'
      AND runtime_mode='approval-required' AND deleted_at IS NULL AND deleting_at IS NULL AND archived_at IS NULL`;
  if (!caller) return yield* denied;
  const history = yield* events.readThreadRecentUserTurnEvents({ threadId, limit: 8 });
  const start = history.at(-1);
  if (
    start?.type !== "thread.turn-start-requested" ||
    start.payload.threadId !== threadId ||
    (explicitPeer &&
      (start.payload.interactionMode !== "default" ||
        start.payload.bootstrapSourceThreadId ||
        start.payload.nextTurnWorkspace)) ||
    start.payload.runtimeMode !== "approval-required"
  )
    return yield* denied;
  const origins = workspaceUserSegments(start, history);
  const [origin] = origins;
  if (!origin || origins.length !== 1 || origin.references?.length) return yield* denied;
  // Only an explicit peer selector enters the network lane. The original
  // event, including its exact host spelling, is checked below.
  const focus =
    explicitPeer && origin.text.startsWith("ask a worker to review ")
      ? requestedFocus(origin.text)
      : undefined;
  const verb = focus ? "review" : explicitPeer ? "count bytes in" : "inspect";
  const suffix = focus ? ` for ${profiles[focus].label}` : "";
  const normalized = origin.text
    .slice(0, origin.text.length - suffix.length)
    .replace("ask a worker to count bytes in ", "ask a worker to inspect ")
    .replace(" on peer ", " on ");
  const parsed = interpretWorkspaceRequest(explicitPeer ? { ...origin, text: normalized } : origin);
  if (parsed.kind !== "new" || parsed.clauses.length !== 1) return yield* denied;
  const clause = parsed.clauses[0];
  const span = clause?.targets[0];
  if (
    !clause ||
    clause.workers !== 1 ||
    clause.recipientId ||
    clause.action !== "inspect" ||
    clause.targets.length !== 1 ||
    !span?.relative ||
    !span.host ||
    span.folder ||
    span.worktreePath ||
    span.host === "this computer" ||
    !Schema.is(PeerReviewFile)(span.relative) ||
    (!focus && span.relative.includes("/")) ||
    origin.text !==
      `ask a worker to ${verb} ${span.relative} in ${span.literal} on ${explicitPeer ? "peer " : ""}${span.host}${suffix}`
  )
    return yield* denied;
  const at = Date.parse(start.occurredAt);
  if (!Number.isSafeInteger(at)) return yield* denied;
  const { commandId, messageId, sourceSequence, turnSequence } = origin;
  return {
    at,
    review: !!focus,
    ...(focus ? { focus } : {}),
    turnId: start.eventId,
    project: span.literal,
    leaf: span.relative,
    host: span.host,
    callerProject: caller.projectId,
    origin: { threadId, commandId, messageId, sourceSequence, turnSequence },
  };
});

// Every pickup, bind, consume and delivery crosses both authority boundaries.
export const inspectAuthority = Effect.fn("peerScopedInspection.authority")(function* (
  deps: ScopedPair,
  expected: { readonly turnId?: string; readonly frozen?: WorkspaceDestination | undefined },
) {
  const { coordinator, worker, channel } = deps;
  if (
    channel.signal.aborted ||
    coordinator.authorityId === worker.authorityId ||
    coordinator.backendId === worker.backendId ||
    !worker.backendId.trim() ||
    !coordinator.backendId.trim() ||
    channel.coordinatorAuthorityId !== coordinator.authorityId ||
    channel.workerAuthorityId !== worker.authorityId
  )
    return yield* denied;
  const request = yield* inspectionIntent(deps);
  if (expected.turnId !== undefined && expected.turnId !== request.turnId) return yield* denied;
  const matches = (yield* coordinator.pairings.list()).filter(
    (p) =>
      p.label === request.host || p.host === request.host || p.workerAuthorityId === request.host,
  );
  const [pairing] = matches;
  if (
    !pairing?.grantId ||
    matches.length !== 1 ||
    pairing.grantRevokedAt !== null ||
    !pairing.grantRecordedAt ||
    pairing.workerAuthorityId !== worker.authorityId ||
    pairing.provider !== "codex" ||
    pairing.coordinatorKeyFingerprint !== channel.coordinatorKeyFingerprint ||
    pairing.hostKeyFingerprint !== channel.hostKeyFingerprint ||
    sshHostKeyFingerprint(pairing.pinnedHostKey) !== channel.hostKeyFingerprint
  )
    return yield* denied;
  const grant = yield* worker.grants.get(pairing.grantId);
  const nowMs = deps.now();
  if (
    !grant ||
    grant.grantId !== pairing.grantId ||
    grant.workerAuthorityId !== worker.authorityId ||
    !Number.isSafeInteger(nowMs) ||
    request.at > nowMs ||
    !(Date.parse(grant.issuedAt) <= request.at) ||
    !(Date.parse(pairing.grantRecordedAt) <= request.at) ||
    !(Date.parse(pairing.hostKeyConfirmedAt) <= request.at) ||
    evaluatePeerGrant({
      grant,
      coordinatorAuthorityId: coordinator.authorityId,
      coordinatorKeyFingerprint: channel.coordinatorKeyFingerprint,
      nowMs,
      action: "delegate",
      requested: {
        runtimeMode: "approval-required",
        providers: [pairing.provider],
        workspaceRoots: [pairing.workspaceRoot],
      },
    })._tag !== "allowed"
  )
    return yield* denied;
  const expires = Math.min(request.at + lifetimeMs, Date.parse(grant.expiresAt));
  if (nowMs >= expires) return yield* denied;
  const project = Option.getOrUndefined(
    yield* worker.projects.getById({ projectId: worker.projectId }),
  );
  const root = pairing.workspaceRoot;
  if (
    !project ||
    project.projectId !== worker.projectId ||
    project.title !== request.project ||
    project.workspaceRoot !== root ||
    project.deletedAt ||
    project.deletingAt ||
    project.providerRuntimeExecutionTargetId !== "local" ||
    project.workspaceExecutionTargetId !== "local" ||
    project.defaultModelSelection?.provider !== pairing.provider ||
    !project.defaultModelSelection.model.trim()
  )
    return yield* denied;
  const live = worker.current();
  if (
    !live ||
    live.transport !== "local" ||
    !live.agentEpoch ||
    live.owner.executionTargetId !== "local" ||
    live.owner.backendId !== worker.backendId ||
    live.owner.platform === "win32" ||
    destinationPath(root, live.owner.platform) !== root ||
    root === "/" ||
    !live.connection.supportsCapability("workspace.scoped-only") ||
    !live.connection.supportsCapability("workspace.scoped-read")
  )
    return yield* denied;
  const id = WorkspaceDestination.fields.id.make(
    stableThreadToolId(
      "peer-inspection",
      JSON.stringify([
        request,
        coordinator.backendId,
        worker.backendId,
        pairing,
        grant,
        project.projectId,
        project.createdAt,
        project.defaultModelSelection,
        expires,
      ]),
    ),
  );
  const frozen = expected.frozen;
  if (
    frozen &&
    (frozen.id !== id ||
      frozen.projectId !== project.projectId ||
      frozen.canonicalRoot !== root ||
      frozen.scope !== "file" ||
      frozen.suffix.length !== 1 ||
      frozen.suffix[0] !== request.leaf ||
      !isDeepStrictEqual(
        { ...frozen.owner, bindingRevision: live.owner.bindingRevision },
        live.owner,
      ))
  )
    return yield* denied;
  const current = () => {
    const now = deps.now();
    return (
      !channel.signal.aborted &&
      worker.current() === live &&
      Number.isSafeInteger(now) &&
      now >= request.at &&
      now < expires
    );
  };
  const lease = {
    connection: live.connection,
    agentEpoch: live.agentEpoch,
    platform: live.owner.platform,
    connectionId: live.agentEpoch,
    current,
    check: () => (current() ? Effect.succeed(undefined) : Effect.fail("untrusted" as const)),
  };
  const identity = yield* workspaceRemoteMetadata.identity(lease);
  const { hostIdentity, accountIdentity, platform } = live.owner;
  if (!isDeepStrictEqual(identity, { hostIdentity, accountIdentity, platform }))
    return yield* denied;
  const metadata = yield* workspaceRemoteMetadata.inspect(lease, {
    owner: live.owner,
    path: posix.join(root, request.leaf),
    scope: "file",
  });
  if (
    !current() ||
    !metadata.leafIdentity ||
    metadata.canonicalRoot !== root ||
    metadata.suffix.length !== 1 ||
    metadata.suffix[0] !== request.leaf
  )
    return yield* denied;
  // The target may have blocked on metadata. A revocation racing that I/O
  // must be observed before authorizing a bind, consume or result delivery.
  const latest = yield* worker.projects.getById({ projectId: worker.projectId });
  if (
    !isDeepStrictEqual(Option.getOrUndefined(latest), project) ||
    !isDeepStrictEqual(yield* inspectionIntent(deps), request) ||
    !isDeepStrictEqual(yield* coordinator.pairings.get(pairing.pairingId), pairing) ||
    !isDeepStrictEqual(yield* worker.grants.get(grant.grantId), grant) ||
    !current()
  )
    return yield* denied;
  const destination = WorkspaceDestination.make({
    ...metadata,
    id,
    projectId: worker.projectId,
    revision: live.owner.bindingRevision,
  });
  return { request, grantId: grant.grantId, expires, live, current, destination };
});

export const verifyParent = Effect.fn("peerScopedInspection.parent")(function* (
  deps: ScopedPair,
  taskId: string,
) {
  const { access, threadId, backendId } = deps.coordinator;
  const active = yield* access.findOpen({ backendId, threadId });
  const task = active?.task;
  const frozen = task?.grants[0];
  if (
    !task ||
    task.taskId !== taskId ||
    task.status !== "active" ||
    task.revision !== 1 ||
    task.assignmentId ||
    task.grants.length !== 1 ||
    frozen?.operation !== "peer-inspect"
  )
    return yield* denied;
  const verified = yield* inspectAuthority(deps, { frozen: frozen.destination });
  if (
    active.sequence !== verified.request.origin.turnSequence ||
    !isDeepStrictEqual(yield* access.inspect(task), task) ||
    !verified.current() ||
    !sameRenewableGrant(
      { ...frozen, operation: "inspect" },
      { operation: "inspect", destination: verified.destination },
    )
  )
    return yield* denied;
  return { ...verified, task, frozen };
});

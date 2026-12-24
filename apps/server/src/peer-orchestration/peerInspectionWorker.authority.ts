import { protocolFocus } from "./peerInspection.profile.ts";
import type { ReviewConfig } from "./peerInspection.review.ts";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Effect, Option, Schema } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { PeerGrant } from "@bigbud/contracts/server/remotePeer.ts";
import { PeerInspectionRequest } from "@bigbud/contracts/server/remotePeer.inspection.ts";
import {
  WorkspaceDestination,
  WorkspaceDestinationOwner,
} from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import { destinationPath } from "../workspace-access/WorkspaceDestination.paths.ts";
import { workspaceRemoteMetadata } from "../workspace-access/WorkspaceRemoteMetadata.ts";
import { evaluatePeerGrant } from "./peerPermission.narrowing.ts";
import type { ScopedPair } from "./peerScopedInspection.authority.ts";
import { PeerWorkerRefusal } from "./peerWorker.status.ts";

export type InspectionWorker = ScopedPair["worker"] & {
  readonly sql: SqlClient.SqlClient;
  readonly grantId: string;
  readonly review?: ReviewConfig;
};

export const refusal = () =>
  PeerWorkerRefusal.of("action-not-allowed", "Scoped peer inspection unavailable.");
export const denied = Effect.fail(refusal());
const decode = Schema.decodeUnknownSync(PeerInspectionRequest, { onExcessProperty: "error" });
const hash = (values: readonly unknown[]) =>
  createHash("sha256").update(JSON.stringify(values)).digest("hex");

/** The route supplies an authenticated grant, not a credential from the payload.
 * Include the exact enrolled identity in the request half of the digest so that
 * cancellation remains possible without an online owner or an unchanged file. */
export const inspectionAuthority = Effect.fn("PeerInspectionWorker.authority")(function* (
  worker: InspectionWorker,
  supplied: PeerGrant,
  raw: PeerInspectionRequest,
) {
  const { grant, input } = yield* Effect.try(() => ({
    grant: structuredClone(supplied),
    input: decode(raw),
  }));
  const { phase, workspaceRoot, issuedAt, leaf } = input;
  const focus = protocolFocus(input.protocol);
  const review = !!focus;
  if (
    !Schema.is(PeerGrant)(grant) ||
    review !== !!worker.review ||
    (review &&
      (!/\.[cm]?[jt]sx?$/iu.test(leaf) ||
        grant.ceiling.runtimeMode !== "approval-required" ||
        grant.ceiling.providers.length !== 1 ||
        grant.ceiling.workspaceRoots.length !== 1 ||
        grant.actions.includes("follow")))
  )
    return yield* denied;
  if (
    !isDeepStrictEqual(input, raw) ||
    !worker.backendId.trim() ||
    !worker.projectId.trim() ||
    grant.grantId !== worker.grantId ||
    input.grantId !== grant.grantId ||
    input.workerAuthorityId !== worker.authorityId ||
    grant.workerAuthorityId !== worker.authorityId ||
    grant.coordinatorAuthorityId === worker.authorityId ||
    !Number.isSafeInteger(issuedAt) ||
    !(Date.parse(grant.issuedAt) <= issuedAt) ||
    (phase === "prepare") !== (input.ticket === undefined) ||
    (phase === "ack") !== (input.resultId !== undefined) ||
    workspaceRoot === "/" ||
    destinationPath(workspaceRoot, "linux") !== workspaceRoot ||
    Buffer.byteLength(posix.join(workspaceRoot, leaf)) > 4095
  )
    return yield* denied;
  const expires = Math.min(issuedAt + 60_000, Date.parse(grant.expiresAt));
  const valid = () => {
    const now = Date.now();
    return (
      issuedAt <= now &&
      now < expires &&
      worker.grantId === grant.grantId &&
      worker.authorityId === input.workerAuthorityId &&
      (phase === "cancel" || process.env.BIGBUD_DISABLE_WORKSPACE_ACCESS !== "1") &&
      evaluatePeerGrant({
        grant,
        coordinatorAuthorityId: grant.coordinatorAuthorityId,
        coordinatorKeyFingerprint: grant.coordinatorKeyFingerprint,
        nowMs: now,
        action: phase === "cancel" ? "cancel" : phase === "ack" ? "status" : "delegate",
        requested: {
          runtimeMode: "approval-required",
          providers: ["codex"],
          workspaceRoots: [workspaceRoot],
        },
      })._tag === "allowed"
    );
  };
  const checkGrant = Effect.gen(function* () {
    const [enrollment] = yield* worker.sql<{
      review_file: string | null;
      review_focus: string;
      purpose: string;
      project_id: string;
    }>`SELECT purpose,project_id,review_file,review_focus FROM peer_inspection_enrollments WHERE grant_id=${grant.grantId}`;
    if (
      !enrollment ||
      enrollment.project_id !== worker.projectId ||
      (review && enrollment.review_focus !== focus) ||
      (enrollment.review_file !== null
        ? !review || enrollment.review_file !== leaf
        : leaf.includes("/")) ||
      enrollment.purpose !== (review ? "review" : "metadata")
    )
      return yield* denied;
    if (!valid() || !isDeepStrictEqual(yield* worker.grants.get(grant.grantId), grant) || !valid())
      return yield* denied;
  });
  yield* checkGrant;
  const requestDigest = hash([
    input.protocol,
    ...(worker.review ? [worker.review.binary, worker.review.endpoint] : []),
    input.dispatchId,
    input.coordinatorThreadId,
    issuedAt,
    input.project,
    workspaceRoot,
    leaf,
    worker.authorityId,
    worker.backendId,
    worker.projectId,
    grant.grantId,
    grant.coordinatorAuthorityId,
    grant.coordinatorKeyFingerprint,
    grant.issuedAt,
    grant.expiresAt,
    grant.actions,
    grant.ceiling.runtimeMode,
    grant.ceiling.providers,
    grant.ceiling.workspaceRoots,
  ]);
  const checkProject = Effect.gen(function* () {
    if (worker.review && !(yield* worker.review.settings.getSettings).providers.codex.enabled)
      return yield* denied;
    const project = Option.getOrUndefined(
      yield* worker.projects.getById({ projectId: worker.projectId }),
    );
    if (
      !project ||
      project.projectId !== worker.projectId ||
      project.title !== input.project ||
      project.workspaceRoot !== workspaceRoot ||
      project.deletedAt ||
      project.deletingAt ||
      project.executionTargetId !== "local" ||
      project.providerRuntimeExecutionTargetId !== "local" ||
      project.workspaceExecutionTargetId !== "local" ||
      project.defaultModelSelection?.provider !== "codex" ||
      (review && Object.keys(project.defaultModelSelection.options ?? {}).length !== 0) ||
      !project.defaultModelSelection.model.trim()
    )
      return yield* denied;
    return project;
  });
  const inspect = Effect.gen(function* () {
    const project = yield* checkProject;
    yield* checkGrant;
    const live = worker.current();
    if (
      !live ||
      !Schema.is(WorkspaceDestinationOwner)(live.owner) ||
      !live.agentEpoch ||
      live.transport !== "local" ||
      live.owner.executionTargetId !== "local" ||
      live.owner.backendId !== worker.backendId ||
      live.owner.platform === "win32"
    )
      return yield* denied;
    const { connection, agentEpoch } = live;
    const owner = { ...live.owner };
    const current = () => {
      const next = worker.current();
      return (
        valid() &&
        next?.connection === connection &&
        next.agentEpoch === agentEpoch &&
        next.transport === "local" &&
        isDeepStrictEqual(owner, next.owner) &&
        connection.supportsCapability("workspace.scoped-only") &&
        connection.supportsCapability("workspace.scoped-read") &&
        connection.supportsCapability("workspace.scoped-metadata")
      );
    };
    const lease = {
      connection,
      agentEpoch,
      connectionId: agentEpoch,
      platform: live.owner.platform,
      current,
      check: () => (current() ? Effect.succeed(undefined) : Effect.fail("untrusted" as const)),
    };
    const identity = yield* workspaceRemoteMetadata.identity(lease);
    const { hostIdentity, accountIdentity, platform } = owner;
    if (!isDeepStrictEqual(identity, { hostIdentity, accountIdentity, platform }))
      return yield* denied;
    yield* checkGrant;
    const filePath = posix.join(workspaceRoot, leaf);
    const root = leaf.includes("/")
      ? yield* workspaceRemoteMetadata.inspect(lease, {
          owner,
          path: workspaceRoot,
          scope: "subtree",
        })
      : null;
    if (
      root &&
      (root.canonicalRoot !== workspaceRoot ||
        root.rootIdentity !== root.leafIdentity ||
        root.suffix.length)
    )
      return yield* denied;
    const metadata = yield* workspaceRemoteMetadata.inspect(lease, {
      owner,
      path: filePath,
      scope: "file",
    });
    if (
      !metadata.leafIdentity ||
      metadata.canonicalRoot !== posix.dirname(filePath) ||
      metadata.suffix.length !== 1 ||
      metadata.suffix[0] !== posix.basename(leaf) ||
      !isDeepStrictEqual(yield* checkProject, project)
    )
      return yield* denied;
    yield* checkGrant;
    if (!current()) return yield* denied;
    // A reconnect may change the scoped process incarnation, never the enrolled
    // project, account, physical directory or exact leaf. Pin the incarnation
    // separately for the entire bind/read sequence.
    const digest = `${requestDigest}:${hash([project.projectId, project.createdAt, project.defaultModelSelection, hostIdentity, accountIdentity, platform, ...(root ? [root.rootIdentity] : []), metadata.rootIdentity, metadata.leafIdentity])}`;
    const destination = WorkspaceDestination.make({
      ...metadata,
      id: WorkspaceDestination.fields.id.make(input.dispatchId),
      projectId: worker.projectId,
      revision: owner.bindingRevision,
    });
    return {
      digest,
      model: project.defaultModelSelection!.model,
      destination,
      leafIdentity: metadata.leafIdentity,
      connection,
      agentEpoch,
      current,
    };
  });
  return { input, expires, requestDigest, checkGrant, inspect };
});

export type InspectionAuthority = Effect.Success<ReturnType<typeof inspectionAuthority>>;

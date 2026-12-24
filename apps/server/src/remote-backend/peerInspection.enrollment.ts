import { ServerSettingsService } from "../ws/serverSettings.ts";
import { MemoryStore } from "../learning/Services/MemoryStore.ts";
import { matchesIsolationEndpoint } from "../workspace-access/WorkspaceIsolationSelection.ts";
import { isAbsolute, relative } from "node:path";
import { realpath, stat } from "node:fs/promises";
import { Effect, Option, Schema } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { PeerGrantId } from "@bigbud/contracts/server/remotePeer.ts";
import { ProjectId } from "@bigbud/contracts/core/baseSchemas.ts";
import { BackendInstance } from "../startup/backendInstance.ts";
import { RemoteBackendIdentityService } from "./identity.service.ts";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import { verifyLocalWorkspaceWatchAgentBinary } from "../remote-agent/localWorkspaceWatchAgent.binary.ts";
import { workspaceRemoteMetadata } from "../workspace-access/WorkspaceRemoteMetadata.ts";
import { localWorkspaceDestinationOwner } from "../workspace-access/WorkspaceDestinationOwners.ts";
import { PeerGrantRepository } from "../persistence/Services/PeerGrants.ts";
import { ProjectionProjectRepository } from "../persistence/Services/ProjectionProjects.ts";
import { makePeerInspectionWorker } from "../peer-orchestration/peerInspectionWorker.ts";

// Chosen by the worker operator, never by the peer payload. A dedicated grant
// may only be narrowed once. Removing the configuration does not widen it.
export const enrollPeerInspection = Effect.fn("enrollPeerInspection")(function* (
  grantId: string,
  projectId: ProjectId,
  binaryPath: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  const instance = yield* BackendInstance;
  const identity = yield* RemoteBackendIdentityService;
  const authorityId = identity.authority.authorityId;
  const sql = yield* SqlClient.SqlClient;
  const grants = yield* PeerGrantRepository;
  const projects = yield* ProjectionProjectRepository;
  const grant = yield* grants.get(grantId);
  const project = Option.getOrUndefined(yield* projects.getById({ projectId }));
  const owner = localWorkspaceDestinationOwner(instance);
  if (
    !owner ||
    !grant ||
    !Schema.is(PeerGrantId)(grantId) ||
    grant.workerAuthorityId !== authorityId ||
    grant.revokedAt !== null ||
    !(Date.parse(grant.expiresAt) > Date.now()) ||
    !project?.workspaceRoot ||
    project.deletedAt ||
    project.deletingAt ||
    project.executionTargetId !== "local" ||
    project.workspaceExecutionTargetId !== "local" ||
    project.providerRuntimeExecutionTargetId !== "local" ||
    project.defaultModelSelection?.provider !== "codex" ||
    !grant.ceiling.workspaceRoots.includes(project.workspaceRoot) ||
    !isAbsolute(binaryPath)
  )
    return yield* Effect.fail(new Error("Missing scoped peer enrollment"));
  yield* Effect.tryPromise(() => instance.assertHeld());
  const [record] =
    yield* sql`INSERT INTO peer_inspection_enrollments(grant_id,project_id) SELECT ${grantId},${projectId}
 WHERE NOT EXISTS(SELECT 1 FROM peer_children WHERE grant_id=${grantId})
 ON CONFLICT(grant_id) DO UPDATE SET project_id=excluded.project_id WHERE project_id=excluded.project_id RETURNING grant_id,purpose`;
  if (!record)
    return yield* Effect.fail(new Error("Cannot reuse a peer grant for a different scope"));
  const endpoint = env.BIGBUD_PEER_REVIEW_RESPONSES_URL;
  const codex = env.BIGBUD_PEER_REVIEW_CODEX_BINARY;
  const memory = Option.getOrUndefined(yield* Effect.serviceOption(MemoryStore));
  const settings = Option.getOrUndefined(yield* Effect.serviceOption(ServerSettingsService));
  const review =
    record.purpose === "review" &&
    memory &&
    settings &&
    process.platform === "darwin" &&
    process.arch === "arm64" &&
    codex &&
    isAbsolute(codex) &&
    endpoint &&
    matchesIsolationEndpoint("codex", endpoint)
      ? { binary: codex, endpoint, memory, settings }
      : undefined;
  if (record.purpose !== "metadata" && !review)
    return yield* Effect.fail(new Error("No qualified target review runtime"));
  const root = project.workspaceRoot;
  const binary = yield* Effect.tryPromise(async () => {
    const path = await realpath(binaryPath);
    const info = await stat(path);
    if (
      path !== binaryPath ||
      !relative(await realpath(root), path).startsWith("../") ||
      !info.isFile() ||
      (info.mode & 0o022) !== 0 ||
      (info.uid !== 0 && info.uid !== process.getuid?.())
    )
      throw new Error("Untrusted scoped owner");
    verifyLocalWorkspaceWatchAgentBinary(path, process.platform, process.arch);
    return path;
  });
  const connection = yield* Effect.acquireRelease(
    Effect.try(() =>
      RemoteAgentConnection.local({
        binaryPath: binary,
        args: ["--scoped-workspace"],
        env: { PATH: "/usr/bin:/bin", LANG: "C" },
      }),
    ),
    (c) => Effect.promise(() => c.closeConfirmed()).pipe(Effect.asVoid),
  );
  let online = true;
  connection.onFailure(() => {
    online = false;
  });
  const { agentEpoch } = yield* Effect.tryPromise(() => connection.handshake()).pipe(
    Effect.timeout("10 seconds"),
  );
  const metadata = yield* workspaceRemoteMetadata.identity({
    connection,
    agentEpoch,
    connectionId: agentEpoch,
    platform: owner.platform === "linux" ? "linux" : "darwin",
    current: () => online,
    check: () => Effect.succeed(undefined),
  });
  if (
    !connection.supportsCapability("workspace.scoped-only") ||
    metadata.accountIdentity !== owner.accountIdentity ||
    metadata.platform !== owner.platform
  )
    return yield* Effect.fail(new Error("Unqualified scoped owner"));
  const reader = {
    connection,
    agentEpoch,
    owner: { ...owner, ...metadata },
    transport: "local" as const,
  };
  const handle = makePeerInspectionWorker({
    backendId: owner.backendId,
    authorityId,
    grantId,
    projectId,
    current: () => (online ? reader : undefined),
    ...(review ? { review } : {}),
    sql,
    grants,
    projects,
  });
  return { connection, grantId, handle };
});

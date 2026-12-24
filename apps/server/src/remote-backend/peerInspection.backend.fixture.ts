import type { PeerReviewFocus } from "@bigbud/contracts/server/remotePeer.inspection.ts";
import { MemoryStoreLive } from "../learning/Layers/MemoryStore.ts";
import { ServerSettingsService } from "../ws/serverSettings.ts";
import { mkdir, writeFile } from "node:fs/promises";
import { relative } from "node:path";
import type { PeerPairing } from "@bigbud/contracts/server/remotePeer.pairing.ts";
import {
  handlePeerPairingRequest,
  type PeerPairingDeps,
} from "../peer-orchestration/peerPairing.ts";
import { join } from "node:path";
import { HttpRouter } from "effect/http";
import { peerGrantOwnerRoute } from "./peerGrantOwnerRoute.ts";
import { makePoster } from "./peerRoutes.test.helpers.ts";
import { PEER_GRANT_OWNER_PATH } from "@bigbud/contracts/constants/remotePeer.constant.ts";
import { PeerGrant } from "@bigbud/contracts/server/remotePeer.ts";
import * as Schema from "effect/Schema";
import { randomUUID } from "node:crypto";
import { CommandId, ProjectId, ThreadId, MessageId } from "@bigbud/contracts/core/baseSchemas.ts";
import { Effect, Exit, Layer, Scope } from "effect";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as SqlClient from "effect/sql/SqlClient";
import { createOrchestrationSystem } from "../orchestration/Layers/OrchestrationEngine.test.helpers.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { OrchestrationEventStoreLive } from "../persistence/Layers/OrchestrationEventStore.ts";
import { PeerGrantRepositoryLive } from "../persistence/Layers/PeerGrants.ts";
import { PeerPairingRepositoryLive } from "../persistence/Layers/PeerPairings.ts";
import { ProjectionProjectRepositoryLive } from "../persistence/Layers/ProjectionProjects.ts";
import { PeerPairingRepository } from "../persistence/Services/PeerPairings.ts";
import { PeerGrantRepository } from "../persistence/Services/PeerGrants.ts";
import { OrchestrationEventStore } from "../persistence/Services/OrchestrationEventStore.ts";
import { ProjectionProjectRepository } from "../persistence/Services/ProjectionProjects.ts";
import { makeWorkspaceTaskAccess } from "../workspace-access/WorkspaceTaskAccess.ts";
import { makeWorkspaceTurnCoordinator } from "../workspace-access/WorkspaceTurnCoordinator.ts";
import { makeWorkspaceDestinationResolver } from "../workspace-access/WorkspaceDestinationResolver.ts";
import {
  localWorkspaceDestinationOwner,
  workspaceDestinationBackendId,
} from "../workspace-access/WorkspaceDestinationOwners.ts";

import { type BackendInstanceShape, BackendInstance } from "../startup/backendInstance.ts";

import { ServerConfig } from "../startup/config.ts";
import { loadRemoteBackendIdentity } from "./authority.ts";
import { RemoteBackendIdentityService } from "./identity.service.ts";
import { makeRemotePeerSocketLive } from "./peerSocket.ts";
import { enrollPeerInspection } from "./peerInspection.enrollment.ts";

export const targetId = ProjectId.make("peer-target");
const model = { provider: "codex" as const, model: "gpt-5.5" };
const run = Effect.runPromise;
const noFallback = async (): Promise<never> => {
  throw new Error("Ordinary file owner is not a peer");
};

export async function openNode(owner: BackendInstanceShape) {
  const dir = owner.stateDir;
  await owner.assertHeld();
  const dispose: Array<() => Promise<void>> = [];
  const close = async () => {
    for (const cleanup of dispose.splice(0).toReversed()) await cleanup();
  };
  try {
    const identity = await loadRemoteBackendIdentity(owner);
    const backendId = workspaceDestinationBackendId(owner);
    if (!backendId) throw new Error("No attested backend identity.");
    const system = await createOrchestrationSystem({
      databaseFilename: join(dir, "state.sqlite"),
      catalog: true,
    });
    dispose.push(system.dispose);
    const data = await system.runSql(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return {
          sql,
          access: makeWorkspaceTaskAccess(sql),
          events: yield* OrchestrationEventStore,
          grants: yield* PeerGrantRepository,
          pairings: yield* PeerPairingRepository,
          projects: yield* ProjectionProjectRepository,
        };
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            OrchestrationEventStoreLive,
            PeerGrantRepositoryLive,
            PeerPairingRepositoryLive,
            ProjectionProjectRepositoryLive,
          ),
        ),
      ),
    );
    const config = await run(
      ServerConfig.pipe(
        Effect.provide(ServerConfig.layerTest(dir, dir).pipe(Layer.provide(NodeServices.layer))),
      ),
    );
    const common = Layer.mergeAll(
      Layer.succeed(BackendInstance, owner),
      Layer.succeed(ServerConfig, { ...config, mode: "remote" as const, stateDir: dir }),
      Layer.succeed(RemoteBackendIdentityService, identity),
      Layer.succeed(OrchestrationEngineService, system.engine),
      Layer.succeed(SqlClient.SqlClient, data.sql),
      Layer.succeed(PeerGrantRepository, data.grants),
      NodeServices.layer,
    );
    const issue = async (
      coordinatorAuthorityId: string,
      coordinatorKeyFingerprint: string,
      root: string,
      review = false,
      options: { reviewFocus?: PeerReviewFocus; reviewFile?: string } = {},
    ) => {
      const app = HttpRouter.toWebHandler(
        peerGrantOwnerRoute.pipe(HttpRouter.provideRequest(common)),
        { disableLogger: true },
      );
      try {
        const response = await makePoster(app)(PEER_GRANT_OWNER_PATH, {
          ...(review
            ? { action: "issue-review", reviewProjectId: targetId, ...options }
            : { action: "issue" }),
          authorityId: identity.authority.authorityId,
          coordinatorAuthorityId,
          coordinatorKeyFingerprint,
          actions: ["delegate", "cancel", "status"],
          ceiling: {
            runtimeMode: "approval-required",
            providers: ["codex"],
            workspaceRoots: [root],
          },
          expiresAt: new Date(Date.now() + 300000).toISOString(),
        });
        if (response.status !== 200)
          throw new Error(`Owner enrollment refused: ${response.status}`);
        return Schema.decodeUnknownSync(PeerGrant)(response.json.grants[0]);
      } finally {
        await app.dispose();
      }
    };
    const project = async (id: ProjectId, title: string, root: string) =>
      system.run(
        system.engine.dispatch({
          type: "project.create",
          commandId: CommandId.make(randomUUID()),
          projectId: id,
          title,
          workspaceRoot: root,
          defaultModelSelection: model,
          providerRuntimeExecutionTargetId: "local",
          workspaceExecutionTargetId: "local",
          createdAt: new Date().toISOString(),
        }),
      );
    const send = async (
      label: string,
      leaf = "main.ts",
      operation: "measure" | "review" | "inspect" = "measure",
      focus: PeerReviewFocus = "error-handling",
    ) => {
      const threadId = ThreadId.make(randomUUID());
      const projectId = ProjectId.make("peer-origin");
      await system.run(
        system.engine.dispatch({
          type: "thread.create",
          commandId: CommandId.make(randomUUID()),
          projectId,
          threadId,
          title: "Caller",
          purpose: "standard",
          interactionMode: "default",
          runtimeMode: "approval-required",
          modelSelection: model,
          branch: null,
          worktreePath: null,
          createdAt: new Date().toISOString(),
        }),
      );
      const commandId = CommandId.make(randomUUID());
      await system.run(
        system.engine.dispatch({
          type: "thread.turn.start",
          commandId,
          threadId,
          message: {
            messageId: MessageId.make(randomUUID()),
            role: "user",
            text: `ask a worker to ${operation === "measure" ? "count bytes in" : operation} ${leaf} in Target on peer ${label}${operation === "review" ? ` for ${focus.replace("-", " ")}` : ""}`,
            attachments: [],
          },
          runtimeMode: "approval-required",
          interactionMode: "default",
          createdAt: new Date().toISOString(),
        }),
      );
      const turn = (await system.run(system.engine.readEventsByCommandId!(commandId))).find(
        (event) => event.type === "thread.turn-start-requested",
      );
      if (!turn) throw new Error("No submitted turn");
      return {
        threadId,
        turnId: turn.eventId,
        sequence: turn.sequence,
        messageId: turn.payload.messageId,
      };
    };
    const coordinator = makeWorkspaceTurnCoordinator({
      access: data.access,
      sql: data.sql,
      events: data.events,
      agent: { getConnection: noFallback, getWorkspaceClient: noFallback },
      resolver: makeWorkspaceDestinationResolver({
        local: localWorkspaceDestinationOwner(owner),
        projects: data.projects,
        lookupRemote: () => Effect.die("No managed workspace fallback"),
        inspectRemote: () => Effect.die("No implicit destination"),
        catalog: {
          getStartupProjectCatalog: () => Effect.die("No discovery"),
          getProjectWorktreePaths: () => Effect.die("No worktree"),
        },
      }),
    });
    const listen = async (
      grantId: string,
      binaryPath: string,
      compatible = true,
      env: NodeJS.ProcessEnv = {},
    ) => {
      const scope = await run(Scope.make());
      dispose.push(() => run(Scope.close(scope, Exit.void)));
      const endpoint = compatible
        ? await run(
            enrollPeerInspection(grantId, targetId, binaryPath, env).pipe(
              Effect.provide(
                Layer.mergeAll(
                  ProjectionProjectRepositoryLive,
                  MemoryStoreLive,
                  ServerSettingsService.layerTest({ providers: { codex: { enabled: true } } }),
                ).pipe(Layer.provideMerge(common)),
              ),
              Scope.provide(scope),
            ),
          )
        : undefined;
      await run(
        Layer.build(makeRemotePeerSocketLive(endpoint).pipe(Layer.provide(common))).pipe(
          Scope.provide(scope),
        ),
      );
      return endpoint?.connection;
    };
    return {
      ...data,
      owner,
      identity,
      authorityId: identity.authority.authorityId,
      backendId,
      common,
      coordinator,
      system,
      listen,
      send,
      project,
      issue,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

// The production SSH owner fixture has its own state root. Mirror its *public*
// key in the disposable coordinator's discovery directory, never a private key.
export async function confirmPairing(dir: string, deps: PeerPairingDeps, peer: PeerPairing) {
  const key = await deps.peerOwner?.ensurePeerCoordinatorKey();
  if (
    !key ||
    key.fingerprint !== peer.coordinatorKeyFingerprint ||
    !peer.grantId ||
    relative(dir, deps.keyDirectory).startsWith("..")
  )
    throw new Error("Unverified local enrollment");
  await mkdir(deps.keyDirectory, { recursive: true, mode: 0o700 });
  await writeFile(join(deps.keyDirectory, "peer_ed25519.pub"), key.publicKey, {
    flag: "wx",
    mode: 0o600,
  });
  const {
    host,
    port,
    pinnedHostKey,
    workerAuthorityId,
    user,
    label,
    workspaceRoot,
    provider,
    runtimeMode,
  } = peer;
  if (host !== "127.0.0.1") throw new Error("Not the loopback fixture");
  const observed = await run(
    handlePeerPairingRequest(deps, { action: "scan-host-key", host, port }),
  );
  if (observed.scannedHostKeys?.[0]?.pinnedHostKey !== pinnedHostKey)
    throw new Error("Wrong worker host key");
  await run(
    handlePeerPairingRequest(deps, {
      action: "save",
      host,
      port,
      pinnedHostKey,
      workerAuthorityId,
      user,
      label,
      workspaceRoot,
      provider,
      runtimeMode,
      confirmPin: true,
    }),
  );
  return run(
    handlePeerPairingRequest(deps, {
      action: "record-grant",
      pairingId: peer.pairingId,
      grantId: peer.grantId,
    }),
  );
}

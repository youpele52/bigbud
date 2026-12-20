/**
 * Worker peer endpoint (WP-8B): a third owner-private Unix socket, separate from the client and
 * mobile sockets, serving only the peer router. Composed by the remote backend only.
 *
 * @module peerSocket
 */
import { ProjectId } from "@bigbud/contracts/core/baseSchemas.ts";
import * as SqlClient from "effect/sql/SqlClient";
import { ProjectionProjectRepositoryLive } from "../persistence/Layers/ProjectionProjects.ts";
import { enrollPeerInspection } from "./peerInspection.enrollment.ts";
import { Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";

import { PeerChildStarterLive } from "../peer-orchestration/peerWorker.starter.layer.ts";
import { PeerChildRepositoryLive } from "../persistence/Layers/PeerChildren.ts";
import { PeerGrantRepositoryLive } from "../persistence/Layers/PeerGrants.ts";
import { remoteUnixHttpServerLive } from "../server.platform.ts";
import { serveIsolatedRemoteRoutes } from "../server.remote.listener.ts";
import { BackendInstance } from "../startup/backendInstance.ts";
import { ServerConfig } from "../startup/config.ts";
import { RemoteBackendAuthorityError } from "./authority.record.ts";
import { makeRemotePeerRoutesLayer, type InspectionEndpoint } from "./peerRoutes.ts";
import { preparePrivateRemoteSocket, type PrivateRemoteSocketOptions } from "./privateSocket.ts";

/** Fixed `remote-peer.sock` beside the client socket; mode 0600, hard-link published. */
export function prepareRemotePeerSocket(
  stateDir: string,
  assertHeld: () => Promise<void>,
  options?: PrivateRemoteSocketOptions,
) {
  return preparePrivateRemoteSocket(stateDir, assertHeld, "peer", options);
}

const socketOperation = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      cause instanceof RemoteBackendAuthorityError
        ? cause
        : new RemoteBackendAuthorityError(
            "unsafe-state",
            "The remote peer socket could not be prepared.",
          ),
  });

/** Binds, seals (0600 + publication) and serves the peer router; releases on scope close. */
export const makeRemotePeerSocketLive = (inspection?: InspectionEndpoint) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      const owner = yield* BackendInstance;
      const socket = yield* Effect.acquireRelease(
        socketOperation(() => prepareRemotePeerSocket(config.stateDir, owner.assertHeld)),
        (prepared) => socketOperation(prepared.release).pipe(Effect.ignoreCause({ log: true })),
      );
      // Peer-only repositories, built once and provided to every peer request.
      // The child starter lives in this scope, so a start outlives the request that began it.
      const repositories = yield* Layer.build(
        Layer.mergeAll(
          PeerGrantRepositoryLive,
          PeerChildStarterLive.pipe(Layer.provideMerge(PeerChildRepositoryLive)),
        ),
      );
      const sql = yield* SqlClient.SqlClient;
      const restricted = (id: string) =>
        id === process.env.BIGBUD_PEER_INSPECTION_GRANT_ID
          ? Effect.succeed(true)
          : sql`SELECT 1 FROM peer_inspection_enrollments WHERE grant_id=${id}`.pipe(
              Effect.map((rows) => rows.length !== 0),
              Effect.orElseSucceed(() => true),
            );
      const serving = serveIsolatedRemoteRoutes(
        makeRemotePeerRoutesLayer(inspection, restricted).pipe(
          HttpRouter.provideRequest(Layer.succeedContext(repositories)),
        ),
      ).pipe(Layer.provide(remoteUnixHttpServerLive(socket.bindPath)));
      return Layer.effectDiscard(socketOperation(socket.seal)).pipe(Layer.provideMerge(serving));
    }),
  );

export const RemotePeerSocketLive = Layer.unwrap(
  Effect.gen(function* () {
    const grantId = process.env.BIGBUD_PEER_INSPECTION_GRANT_ID;
    const projectId = process.env.BIGBUD_PEER_INSPECTION_PROJECT_ID;
    const binary = process.env.BIGBUD_LOCAL_WORKSPACE_AGENT_BINARY;
    if (
      !grantId ||
      !projectId?.trim() ||
      !binary ||
      process.env.BIGBUD_DISABLE_WORKSPACE_ACCESS === "1"
    )
      return makeRemotePeerSocketLive();
    const endpoint = yield* enrollPeerInspection(grantId, ProjectId.make(projectId), binary).pipe(
      Effect.provide(Layer.mergeAll(PeerGrantRepositoryLive, ProjectionProjectRepositoryLive)),
      Effect.catch(() =>
        Effect.logWarning(
          "Scoped peer inspection unavailable; enrolled grant remains restricted.",
        ).pipe(Effect.as(undefined)),
      ),
    );
    return makeRemotePeerSocketLive(endpoint);
  }),
);

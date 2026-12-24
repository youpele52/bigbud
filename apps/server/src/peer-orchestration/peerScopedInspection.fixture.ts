import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer, ManagedRuntime } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { onTestFinished } from "vitest";
import {
  messageEvent,
  turnStartEvent,
} from "../orchestration-tools/ThreadCoordinationConfirmation.test.helpers.ts";
import { PIN } from "../orchestration-tools/peerDispatch.test.helpers.ts";
import { OrchestrationEventStoreLive } from "../persistence/Layers/OrchestrationEventStore.ts";
import { PeerChildRepositoryLive } from "../persistence/Layers/PeerChildren.ts";
import { PeerGrantRepositoryLive } from "../persistence/Layers/PeerGrants.ts";
import { PeerPairingRepositoryLive } from "../persistence/Layers/PeerPairings.ts";
import { ProjectionProjectRepositoryLive } from "../persistence/Layers/ProjectionProjects.ts";
import { makeSqlitePersistenceLive } from "../persistence/Layers/Sqlite.ts";
import { PeerPairingRepository } from "../persistence/Services/PeerPairings.ts";
import { PeerChildRepository } from "../persistence/Services/PeerChildren.ts";
import { PeerGrantRepository } from "../persistence/Services/PeerGrants.ts";
import { OrchestrationEventStore } from "../persistence/Services/OrchestrationEventStore.ts";
import { ProjectionProjectRepository } from "../persistence/Services/ProjectionProjects.ts";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import type { RemoteAgentFrame } from "../remote-agent/remoteAgentProtocol.ts";
import type { WorkspaceReaderConnection } from "../workspace-access/WorkspaceAgentReader.ts";
import { inspectLocalDestination } from "../workspace-access/WorkspaceDestination.local.ts";
import { workspaceRemoteMetadata } from "../workspace-access/WorkspaceRemoteMetadata.ts";
import { makeWorkspaceTaskAccess } from "../workspace-access/WorkspaceTaskAccess.ts";
import {
  COORDINATOR_AUTHORITY,
  WORKER_AUTHORITY,
  peerGrantFixture,
  peerUuid,
} from "./peerFixtures.test.helpers.ts";
import { sshHostKeyFingerprint } from "./peerCoordinator.transport.ts";
import { makeScopedPeerInspection } from "./peerScopedInspection.ts";

const caller = ThreadId.make("coordinator");
const projectId = ProjectId.make("target");
export const text = "ask a worker to inspect main.ts in Target on worker-one";
export const sample = "private fixture text";
const issuedAt = "2026-11-10T11:59:59.000Z";
const at = "2026-11-10T12:00:00.000Z";
const platform = process.platform === "darwin" ? "darwin" : "linux";
function makeBackend(path: string) {
  return ManagedRuntime.make(
    Layer.mergeAll(
      OrchestrationEventStoreLive,
      PeerGrantRepositoryLive,
      PeerChildRepositoryLive,
      PeerPairingRepositoryLive,
      ProjectionProjectRepositoryLive,
    ).pipe(
      Layer.provideMerge(makeSqlitePersistenceLive(path, { worker: false })),
      Layer.provide(NodeServices.layer),
    ),
  );
}
const services = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return {
    sql,
    access: makeWorkspaceTaskAccess(sql),
    events: yield* OrchestrationEventStore,
    grants: yield* PeerGrantRepository,
    children: yield* PeerChildRepository,
    pairings: yield* PeerPairingRepository,
    projects: yield* ProjectionProjectRepository,
  };
});

// Synthetic filesystem endpoint for deterministic cancellation windows. The native
// case below replaces it with a real, local scoped-only Rust process.
function simulatedReader() {
  const owner: WorkspaceReaderConnection["owner"] = {
    backendId: "worker-backend",
    executionTargetId: "local",
    hostIdentity: `machine-v1:${"c".repeat(64)}`,
    accountIdentity: "uid:1000",
    platform,
    bindingRevision: 1,
  };
  const controls = {
    measurements: 0,
    requests: 0,
    beforeMeasure: async () => {},
    afterMeasure: async () => {},
  };
  const connection = {
    supportsCapability: (name: string) =>
      ["workspace.scoped-only", "workspace.scoped-read", "workspace.scoped-metadata"].includes(
        name,
      ),
    request: async (frame: RemoteAgentFrame) => {
      if (frame.type === "scopedMetadataRequest") {
        const { requestId, agentEpoch, scope, path } = frame.value;
        if (frame.value.measure) {
          controls.requests++;
          await controls.beforeMeasure();
        }
        const data = scope
          ? await Effect.runPromise(inspectLocalDestination({ owner, path, scope: "file" }))
          : null;
        if (frame.value.measure) {
          controls.measurements++;
          await controls.afterMeasure();
        }
        return {
          type: "scopedMetadataResponse",
          value: {
            requestId,
            agentEpoch,
            scope,
            platform,
            hostIdentity: owner.hostIdentity,
            accountIdentity: owner.accountIdentity,
            canonicalRoot: data?.canonicalRoot ?? "",
            rootIdentity: data?.rootIdentity ?? "",
            leaf: data?.suffix[0] ?? "",
            leafIdentity: data?.leafIdentity ?? "",
            absent: !!data && !data.leafIdentity,
            ...(frame.value.measure
              ? { measurement: { sizeBytes: Buffer.byteLength(sample) } }
              : {}),
            errorCode: "",
          },
        };
      }
      throw new Error("Metadata-only fixture refuses all file-content operations");
    },
  } as unknown as RemoteAgentConnection;
  const reader: WorkspaceReaderConnection = {
    owner,
    connection,
    transport: "local",
    agentEpoch: "fixture",
  };
  return { reader, controls };
}

export async function pairedFixture(binaryPath?: string) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "peer-scope-")));
  const root = join(dir, "worker-project");
  let coordinator = makeBackend(join(dir, "coordinator.sqlite"));
  let worker = makeBackend(join(dir, "worker.sqlite"));
  let native: RemoteAgentConnection | undefined;
  onTestFinished(async () => {
    try {
      await native?.closeConfirmed();
    } finally {
      await coordinator.dispose();
      await worker.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });
  await mkdir(root, { mode: 0o700 });
  await writeFile(join(root, "main.ts"), sample);
  await writeFile(join(root, "sibling.ts"), "not granted");
  const { reader, controls } = simulatedReader();
  const state = { now: Date.parse(at), reader: reader as WorkspaceReaderConnection | undefined };
  let generation = 0;
  async function startOwner() {
    if (!binaryPath) return;
    native = RemoteAgentConnection.local({
      binaryPath,
      args: ["--scoped-workspace"],
      env: { HOME: dir, PATH: "/usr/bin:/bin", LANG: "C" },
    });
    const { agentEpoch } = await native.handshake();
    const identity = await Effect.runPromise(
      workspaceRemoteMetadata.identity({
        connection: native,
        agentEpoch,
        connectionId: "fixture",
        platform,
        current: () => true,
        check: () => Effect.succeed(undefined),
      }),
    );
    state.reader = {
      ...reader,
      connection: native,
      agentEpoch,
      owner: { ...reader.owner, ...identity, bindingRevision: ++generation },
    };
  }
  await startOwner();
  const grant = peerGrantFixture(1, {
    issuedAt,
    ceiling: { runtimeMode: "approval-required", providers: ["codex"], workspaceRoots: [root] },
  });
  const peer = {
    pairingId: peerUuid(3, 1),
    label: "worker-one",
    workerAuthorityId: WORKER_AUTHORITY,
    host: "worker.invalid",
    port: 22,
    user: "fixture",
    pinnedHostKey: PIN,
    hostKeyFingerprint: sshHostKeyFingerprint(PIN),
    hostKeyConfirmedAt: issuedAt,
    workspaceRoot: root,
    provider: "codex" as const,
    runtimeMode: "approval-required" as const,
    coordinatorKeyFingerprint: grant.coordinatorKeyFingerprint,
  };
  let link = new AbortController();
  const channel = {
    coordinatorAuthorityId: COORDINATOR_AUTHORITY,
    workerAuthorityId: WORKER_AUTHORITY,
    coordinatorKeyFingerprint: grant.coordinatorKeyFingerprint,
    hostKeyFingerprint: peer.hostKeyFingerprint,
  };
  const connect = async () => {
    const a = await coordinator.runPromise(services);
    const b = await worker.runPromise(services);
    const deps = {
      coordinator: {
        ...a,
        authorityId: COORDINATOR_AUTHORITY,
        backendId: "coordinator-backend",
        threadId: caller,
      },
      worker: {
        ...b,
        authorityId: WORKER_AUTHORITY,
        backendId: "worker-backend",
        projectId,
        current: () => state.reader,
      },
      channel: { ...channel, signal: link.signal },
      now: () => state.now,
    };
    return { a, b, deps, session: makeScopedPeerInspection(deps) };
  };
  const initial = await connect();
  const { a, b } = initial;
  const run = Effect.runPromise;
  await run(
    a.sql`INSERT INTO projection_threads(thread_id,project_id,title,purpose,model_selection_json,runtime_mode,interaction_mode,created_at,updated_at) VALUES (${caller},'origin','caller','standard','{"provider":"codex","model":"test"}','approval-required','default',${at},${at})`,
  );
  await run(
    b.sql`INSERT INTO projection_projects(project_id,title,workspace_root,default_model_selection_json,scripts_json,created_at,updated_at,last_used_at) VALUES (${projectId},'Target',${root},'{"provider":"codex","model":"fixture"}','[]',${at},${at},${at})`,
  );
  await run(a.pairings.save({ connection: peer, at: issuedAt }));
  await run(a.pairings.recordGrant(peer.pairingId, grant.grantId, issuedAt));
  await run(b.grants.issue({ grant, localCeiling: grant.ceiling }));
  let n = 0;
  async function send(body = text, role: "user" | "assistant" = "user", commandId = `client-${n}`) {
    const input = { threadId: caller, messageId: `m-${++n}`, commandId };
    await run(a.events.append(messageEvent({ ...input, sequence: n * 2 - 1, text: body, role })));
    const start = turnStartEvent({ ...input, sequence: n * 2 });
    if (start.type !== "thread.turn-start-requested") throw new Error("missing start");
    return (
      await run(
        a.events.append({
          ...start,
          payload: { ...start.payload, runtimeMode: "approval-required" },
        }),
      )
    ).eventId;
  }
  async function restart() {
    link.abort();
    link = new AbortController();
    await native?.closeConfirmed();
    await startOwner();
    await coordinator.dispose();
    await worker.dispose();
    coordinator = makeBackend(join(dir, "coordinator.sqlite"));
    worker = makeBackend(join(dir, "worker.sqlite"));
    return connect();
  }
  return { ...initial, send, restart, state, controls, root, peer, grant, link };
}

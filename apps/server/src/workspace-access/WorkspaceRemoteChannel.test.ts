import { Effect, Layer } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { ProjectionCatalogQueryLive } from "../orchestration/Layers/ProjectionCatalogQuery.ts";
import { ProjectionProjectRepositoryLive } from "../persistence/Layers/ProjectionProjects.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import { RemoteAgentRuntimeOwnersLive } from "../persistence/Layers/RemoteAgentRuntimeBindings.ts";
import { RemoteAgentRuntimeOwners } from "../persistence/Layers/RemoteAgentRuntimeBindings.service.ts";
import { BackendInstance } from "../startup/backendInstance.ts";
import * as startups from "../remote-agent/remoteAgentInstalledStartup.state.ts";
import * as trusted from "../ssh/sshTrustedTargets.ts";
import * as dedicated from "./WorkspaceRemoteOpen.ts";
import { WorkspaceDestinationResolverLive } from "./WorkspaceDestinationOwners.ts";
import { expect, it, vi } from "vitest";
import { WorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import { fixture, target, request, runtime, content, sha256 } from "./WorkspaceRemote.fixture.ts";
import { executeAuthenticatedWorkspaceRead } from "./WorkspaceOwner.agent.ts";
import { publishApprovedWorkspaceFile } from "./WorkspaceOwner.create.ts";

it.runIf(process.platform === "linux" || process.platform === "darwin")(
  "opens only a dedicated child for a live admitted project and closes it with the layer",
  async () => {
    const { pool, create, calls, openChild, closeChild } = fixture();
    const child = vi.spyOn(dedicated, "openWorkspaceChild").mockImplementation(openChild);
    await pool.get(target);
    const lookup = vi
      .spyOn(startups, "installedRemoteAgentStartup")
      .mockImplementation((id) =>
        id === target
          ? ({ managed: true, pool } as unknown as NonNullable<
              ReturnType<typeof startups.installedRemoteAgentStartup>
            >)
          : null,
      );
    const approved = vi.spyOn(trusted, "trustedSshTargetIds").mockResolvedValue([target]);
    const layer = WorkspaceDestinationResolverLive.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          Layer.succeed(BackendInstance, {
            machineId: `machine-v1:${"b".repeat(64)}`,
            stateDir: "/state",
            nonce: "fixture",
            assertHeld: async () => {},
            hostname: "local",
            lockPath: "/fixture.lock",
            startedAt: null,
            pid: 1,
            classifyOwner: () => "live",
          }),
          RemoteAgentRuntimeOwnersLive,
          ProjectionCatalogQueryLive,
          ProjectionProjectRepositoryLive,
        ),
      ),
      Layer.provideMerge(SqlitePersistenceMemory),
    );
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const resolver = yield* WorkspaceDestinationResolver;
          const sql = yield* SqlClient.SqlClient;
          const store = yield* RemoteAgentRuntimeOwners;
          yield* sql`INSERT INTO projection_projects
       (project_id,title,workspace_execution_target_id,workspace_root,scripts_json,created_at,updated_at,last_used_at,deleting_at,deleted_at)
       VALUES ('fixture','test',${target},'/project','[]','2026-01-01','2026-01-01','2026-01-01',NULL,NULL)`;
          expect((yield* resolver.resolve(request)).status).toBe("untrusted");
          yield* Effect.promise(() =>
            store.bindConnection(target, "conn-1", { runtime, expectedEpoch: "epoch-1" }),
          );
          yield* resolver.search("test");
          expect(child).not.toHaveBeenCalled();
          const result = yield* resolver.resolve(request);
          if (result.status !== "resolved") throw new Error(result.status);
          expect(resolver.currentRemote(target)?.connection).not.toBe(pool.liveConnection(target));
          expect(resolver.currentRemote(target)?.agentEpoch).toBe("child-epoch");
          expect(child).toHaveBeenCalledTimes(1);
          expect(calls).toEqual(["scopedMetadataRequest", "scopedMetadataRequest"]);
          yield* Effect.promise(() =>
            store.bindConnection(target, "replacement", { runtime, expectedEpoch: "epoch-2" }),
          );
          expect((yield* resolver.revalidate(request, result.destination)).status).toBe(
            "untrusted",
          );
          expect(resolver.currentRemote(target)).toBeUndefined();
          expect(create).toHaveBeenCalledTimes(1);
        }).pipe(Effect.provide(layer)),
      );
      expect(closeChild).toHaveBeenCalledTimes(1);
    } finally {
      child.mockRestore();
      lookup.mockRestore();
      approved.mockRestore();
      pool.closeAll();
    }
  },
);

it("never dials while offline and rejects a live but unqualified agent", async () => {
  const { resolver, pool, create } = fixture(["workspace.scoped-read"]);
  expect(await Effect.runPromise(resolver.resolve(request))).toEqual({ status: "offline" });
  expect(create).not.toHaveBeenCalled();
  await pool.get(target);
  expect(await Effect.runPromise(resolver.resolve(request))).toEqual({ status: "offline" });
  expect(resolver.currentRemote(target)).toBeUndefined();
  expect(create).toHaveBeenCalledTimes(1);
});

it("does not expose a connection on discovery or identity alone, or after disconnect", async () => {
  const { resolver, channel, pool, create, metadata } = fixture();
  const probe = vi.spyOn(metadata, "identity");
  await pool.get(target);
  await Effect.runPromise(channel.remoteCandidate(target));
  expect(probe).not.toHaveBeenCalled();
  await Effect.runPromise(channel.lookupRemote(request.target));
  expect(resolver.currentRemote(target)).toBeUndefined();
  const result = await Effect.runPromise(resolver.resolve(request));
  if (result.status !== "resolved") throw new Error(result.status);
  expect(resolver.currentRemote(target)?.owner).toEqual(result.destination.owner);
  pool.close(target);
  expect(resolver.currentRemote(target)).toBeUndefined();
  expect((await Effect.runPromise(resolver.revalidate(request, result.destination))).status).toBe(
    "offline",
  );
  expect(create).toHaveBeenCalledTimes(1);
  await pool.get(target);
  expect(
    (await Effect.runPromise(resolver.revalidate(request, result.destination))).status,
  ).not.toBe("resolved");
});

it("rejects owner identity drift and changed durable admission during inspection", async () => {
  const { resolver, pool, metadata, state } = fixture();
  await pool.get(target);
  const original = await Effect.runPromise(resolver.resolve(request));
  if (original.status !== "resolved") throw new Error(original.status);
  state.account = "uid:other";
  expect((await Effect.runPromise(resolver.revalidate(request, original.destination))).status).toBe(
    "untrusted",
  );
  expect(resolver.currentRemote(target)).toBeUndefined();
  const inspect = metadata.inspect;
  vi.spyOn(metadata, "inspect").mockImplementation((lease, probe) => {
    state.connectionId = "different";
    return inspect(lease, probe);
  });
  expect((await Effect.runPromise(resolver.resolve(request))).status).toBe("untrusted");
  expect(resolver.currentRemote(target)).toBeUndefined();
});

it("refuses a Windows SID account or platform from a Linux lease", async () => {
  const { resolver, pool, metadata, state } = fixture();
  await pool.get(target);
  state.account = "sid:S-1-5-21-1004336348-1177238915-682003330-1001";
  expect((await Effect.runPromise(resolver.resolve(request))).status).toBe("untrusted");
  state.account = "uid:1002";
  const identity = metadata.identity;
  vi.spyOn(metadata, "identity").mockImplementation((lease) =>
    identity(lease).pipe(
      Effect.map((value) => ({
        ...value,
        platform: "win32" as const,
        accountIdentity: "sid:S-1-5-21-1004336348-1177238915-682003330-1001",
      })),
    ),
  );
  expect((await Effect.runPromise(resolver.resolve(request))).status).toBe("untrusted");
  expect(resolver.currentRemote(target)).toBeUndefined();
});

it("rejects metadata substitution, host removal and a lost connection during discovery", async () => {
  const { metadata, resolver, pool, state, create } = fixture();
  await pool.get(target);
  const inspect = metadata.inspect;
  const spy = vi.spyOn(metadata, "inspect");
  spy.mockImplementationOnce((lease, probe) =>
    inspect(lease, probe).pipe(Effect.map((data) => ({ ...data, suffix: ["sibling"] }))),
  );
  expect((await Effect.runPromise(resolver.resolve(request))).status).toBe("untrusted");
  expect(resolver.currentRemote(target)).toBeUndefined();
  spy.mockImplementationOnce((lease, probe) => {
    state.removed = true;
    return inspect(lease, probe);
  });
  expect((await Effect.runPromise(resolver.resolve(request))).status).toBe("untrusted");
  expect(resolver.currentRemote(target)).toBeUndefined();
  state.removed = false;
  spy.mockImplementationOnce((lease, probe) => {
    pool.close(target);
    return inspect(lease, probe);
  });
  expect((await Effect.runPromise(resolver.resolve(request))).status).not.toBe("resolved");
  expect(resolver.currentRemote(target)).toBeUndefined();
  expect(create).toHaveBeenCalledTimes(1);
});

it.each(["read", "create"])("keeps %s on the authenticated scoped protocol", async (operation) => {
  const { resolver, pool, state, calls } = fixture();
  state.missing = operation === "create";
  await pool.get(target);
  const result = await Effect.runPromise(resolver.resolve(request));
  if (result.status !== "resolved") throw new Error(result.status);
  const { owner, canonicalRoot, rootIdentity, revision, leafIdentity } = result.destination;
  const binding = {
    backend: "remote-agent" as const,
    hostId: owner.hostIdentity,
    accountId: owner.accountIdentity,
    generation: owner.bindingRevision,
    canonicalRoot,
    rootIdentity,
    relativePath: "leaf",
    revision,
    taskRevision: 1,
    leaseId: "fixture-lease",
  };
  const signal = new AbortController().signal;
  const current = () => {
    const live = resolver.currentRemote(target);
    if (!live) throw new Error("offline");
    return { ...live, binding };
  };
  if (operation === "read" && leafIdentity) {
    expect(
      await executeAuthenticatedWorkspaceRead(
        binding,
        { kind: "read", maxBytes: 32 },
        async () => ({ ...current(), leafIdentity }),
        signal,
      ),
    ).toMatchObject({ kind: "read", version: sha256 });
    expect(calls).toEqual(["scopedReadBindRequest", "scopedReadRequest"]);
  } else {
    expect(
      await publishApprovedWorkspaceFile(
        binding,
        content,
        async () => ({ ...current(), leafIdentity: null }),
        signal,
      ),
    ).toEqual({ kind: "written", version: sha256 });
    expect(calls).toEqual(["scopedCreateStageRequest", "scopedCreatePublishRequest"]);
  }
});

it("recovers an exact receipt on a new identity-only channel without opening a file or dialing a host", async () => {
  const { resolver, pool, channel, state, calls, metadata, create } = fixture();
  state.missing = true;
  await pool.get(target);
  const original = await Effect.runPromise(resolver.resolve(request));
  if (original.status !== "resolved") throw new Error(original.status);
  pool.close(target);
  const proof = {
    invocation: {
      backendId: "backend",
      threadId: "caller",
      taskId: "task",
      revision: 1,
      turnId: "turn",
      sessionEpoch: "1",
      nativeThreadId: "native",
      nativeTurnId: "native-turn",
      handle: "binding",
      invocationId: "invocation",
      digest: "digest",
      grant: { operation: "create", destination: original.destination },
    },
    version: sha256,
    size: content.length,
  };
  expect(await Effect.runPromise(channel.publicationStatus(proof))).toBe("unknown");
  expect(create).toHaveBeenCalledTimes(1);
  state.childEpoch = "another";
  await pool.get(target);
  const inspect = vi.spyOn(metadata, "inspect");
  await Effect.runPromise(resolver.resolveOwner({ executionTargetId: target }));
  expect(await Effect.runPromise(channel.publicationStatus(proof))).toBe("confirmed");
  expect(calls).toEqual(["scopedPublicationRequest"]);
  expect(resolver.currentRemote(target)).toBeUndefined();
  expect(inspect).not.toHaveBeenCalled();
  state.removed = true;
  expect(await Effect.runPromise(Effect.flip(channel.publicationStatus(proof)))).toBe("untrusted");
  expect(calls).toHaveLength(1);
});

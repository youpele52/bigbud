import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { ProjectId } from "@bigbud/contracts/core/baseSchemas.ts";
import { Effect, Layer, Option } from "effect";
import { expect, it, vi } from "vitest";
import { ProjectionCatalogQueryLive } from "../orchestration/Layers/ProjectionCatalogQuery.ts";
import { ProjectionProjectRepositoryLive } from "../persistence/Layers/ProjectionProjects.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import { RemoteBackendProfilesLive } from "../persistence/Layers/RemoteBackendProfiles.ts";
import {
  RemoteBackendProfileRecord,
  RemoteBackendProfiles,
} from "../persistence/Services/RemoteBackendProfiles.ts";
import { BackendInstance, type BackendInstanceShape } from "../startup/backendInstance.ts";
import {
  makeWorkspaceDestinationResolver,
  WorkspaceDestinationResolver,
} from "./WorkspaceDestinationResolver.ts";
import {
  localWorkspaceDestinationOwner,
  makeWorkspaceDestinationOwners,
  makeWorkspaceDestinationOwnersLayer,
  scopeWorkspaceDestinationResolver,
  workspaceDestinationBackendId,
  WorkspaceDestinationResolverLive,
  type WorkspaceRemoteMetadataChannel,
} from "./WorkspaceDestinationOwners.ts";

const instance: BackendInstanceShape = {
  machineId: `machine-v1:${"a".repeat(64)}`,
  stateDir: "/state",
  nonce: "private-instance-token",
  assertHeld: async () => {},
  hostname: "ignored",
  lockPath: "/state/backend.lock",
  startedAt: null,
  pid: 1,
  classifyOwner: () => "live",
};
const root = realpathSync(tmpdir());
const localRequest = {
  target: { executionTargetId: "local" },
  path: root,
  scope: "subtree",
} as const;
const remoteRequest = { target: { alias: "saved" }, path: "/project", scope: "subtree" } as const;
const projectId = ProjectId.make("project");
const hex = "a".repeat(64);
const pin = `sha256:${hex}`;
const profile = RemoteBackendProfileRecord.make({
  profileId: "test",
  requestId: "request",
  executionTargetId: "ssh:host=remote&user=account",
  label: "Saved",
  authorityId: "a".repeat(32),
  keyFingerprint: pin,
  keyEpoch: 1,
  hostIdentity: pin,
  installationFingerprint: pin,
  remoteHome: "/home/account",
  graphVersion: "1",
  graphTarget: "x86_64-unknown-linux-gnu",
  graphArchiveSha256: hex,
  graphManifestSha256: hex,
  graphRoot: "/graph",
  nodeBinary: "/node",
  nodeSha256: hex,
  helperEntry: "/helper",
  helperSha256: hex,
  bootEnabled: false,
  createdAt: "now",
});
function fixture(
  currentRemote?: () => WorkspaceRemoteMetadataChannel | undefined,
  records = [profile],
  backend = instance,
) {
  const owners = makeWorkspaceDestinationOwners(
    backend,
    {
      list: () => Effect.succeed(records),
      findByTarget: (target) =>
        Effect.succeed(records.find((item) => item.executionTargetId === target)),
    },
    currentRemote ? { currentRemote } : {},
  );
  return makeWorkspaceDestinationResolver({
    ...owners,
    projects: {
      getById: () =>
        Effect.succeed(
          Option.some({
            projectId,
            title: "Project",
            workspaceRoot: root,
            workspaceExecutionTargetId: "local",
            executionTargetId: "local",
            providerRuntimeExecutionTargetId: "local",
            defaultModelSelection: null,
            scripts: [],
            createdAt: "",
            updatedAt: "",
            deletedAt: null,
            deletingAt: null,
          }),
        ),
    },
    catalog: {
      getStartupProjectCatalog: () =>
        Effect.succeed({ projectionSequence: 1, remainingCount: 0, projects: [] }),
      getProjectWorktreePaths: () =>
        Effect.succeed({ projectId, truncated: false, worktreePaths: [] }),
    },
  });
}
const channel: WorkspaceRemoteMetadataChannel = {
  pins: profile,
  accountIdentity: "uid:1000",
  bindingRevision: 1,
  inspect: ({ owner, path, scope }) =>
    Effect.succeed({
      owner,
      canonicalRoot: path,
      rootIdentity: "directory",
      scope,
      suffix: [],
      leafIdentity: "directory",
    }),
};
const supported = process.platform === "linux" || process.platform === "darwin";

it.runIf(supported)(
  "composes with existing backend ownership, no remote services or new identity",
  async () => {
    const live = WorkspaceDestinationResolverLive.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(BackendInstance, instance),
          ProjectionCatalogQueryLive,
          ProjectionProjectRepositoryLive,
        ),
      ),
      Layer.provide(SqlitePersistenceMemory),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const resolver = yield* WorkspaceDestinationResolver;
        expect(resolver.localOwner?.backendId).toBe(workspaceDestinationBackendId(instance));
        expect(resolver.localOwner?.hostIdentity).toBe(instance.machineId);
        expect(JSON.stringify(resolver.localOwner)).not.toContain(instance.nonce);
        expect((yield* resolver.resolve(localRequest)).status).toBe("resolved");
        expect((yield* resolver.resolve(remoteRequest)).status).toBe("untrusted");
        expect(resolver.currentRemote(profile.executionTargetId)).toBeUndefined();
      }).pipe(Effect.provide(live)),
    );
  },
);

it.runIf(supported)(
  "resolves an alias from persisted pins only with a connected metadata owner",
  async () => {
    let current: WorkspaceRemoteMetadataChannel | undefined;
    const live = makeWorkspaceDestinationOwnersLayer({ currentRemote: () => current }).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          Layer.succeed(BackendInstance, instance),
          ProjectionCatalogQueryLive,
          ProjectionProjectRepositoryLive,
          RemoteBackendProfilesLive,
        ),
      ),
      Layer.provide(SqlitePersistenceMemory),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const profiles = yield* RemoteBackendProfiles;
        const resolver = yield* WorkspaceDestinationResolver;
        expect((yield* resolver.resolve(remoteRequest)).status).toBe("untrusted");
        yield* profiles.insert(profile);
        expect((yield* resolver.resolve(remoteRequest)).status).toBe("offline");
        current = channel;
        expect((yield* resolver.resolve(remoteRequest)).status).toBe("resolved");
      }).pipe(Effect.provide(live)),
    );
  },
);

it("does not fall back to a hostname when identity or lock is missing", async () => {
  expect(localWorkspaceDestinationOwner({ ...instance, machineId: null })).toBeNull();
  const lost = fixture(undefined, [], {
    ...instance,
    assertHeld: async () => {
      throw new Error("lost");
    },
  });
  expect(await Effect.runPromise(lost.resolve(localRequest))).toEqual({ status: "unavailable" });
});

it.runIf(supported)(
  "invalidates snapshots across backend restarts and isolates request aliases and references",
  async () => {
    const resolver = fixture();
    const found = await Effect.runPromise(resolver.resolve(localRequest));
    if (found.status !== "resolved") throw new Error(found.status);
    const { destination } = found;
    const selection = { request: localRequest, destination };
    const hint = {
      workspace: {
        destinationId: destination.id,
        hostId: destination.owner.hostIdentity,
        hostLabel: "Host",
        kind: "path",
      },
      path: root,
      entryKind: "directory",
    } as const;
    const scoped = scopeWorkspaceDestinationResolver(resolver, {
      references: [selection],
      projectAliases: [{ alias: "Pinned", projectId }],
    });
    expect(await Effect.runPromise(scoped.resolveReference(hint))).toEqual(selection);
    expect(
      (await Effect.runPromise(scoped.resolveProjectAlias("pinned")))?.destination.projectId,
    ).toBe(projectId);
    const other = scopeWorkspaceDestinationResolver(resolver, {});
    expect(await Effect.runPromise(other.resolveReference(hint))).toBeNull();
    expect(await Effect.runPromise(other.resolveProjectAlias("pinned"))).toBeNull();
    const restarted = fixture(undefined, [], { ...instance, nonce: "different" });
    expect(await Effect.runPromise(restarted.revalidate(localRequest, destination))).toEqual({
      status: "unavailable",
    });
  },
);

it.runIf(supported)(
  "requires independent live proof of every saved pin, without probing on mismatch",
  async () => {
    expect(await Effect.runPromise(fixture().resolve(remoteRequest))).toEqual({
      status: "offline",
    });
    const inspect = vi.fn(channel.inspect);
    for (const field of [
      "authorityId",
      "keyFingerprint",
      "keyEpoch",
      "hostIdentity",
      "installationFingerprint",
      "executionTargetId",
      "remoteHome",
    ]) {
      const changed = { ...channel, pins: { ...profile, [field]: "changed" }, inspect };
      expect(await Effect.runPromise(fixture(() => changed).resolve(remoteRequest))).toEqual({
        status: "untrusted",
      });
    }
    expect(inspect).not.toHaveBeenCalled();
    const ambiguous = fixture(
      () => channel,
      [profile, { ...profile, executionTargetId: "ssh:other" }],
    );
    expect(await Effect.runPromise(ambiguous.resolve(remoteRequest))).toEqual({
      status: "untrusted",
    });
  },
);

it.runIf(supported)(
  "uses only the pinned metadata channel and rejects disconnect during inspection",
  async () => {
    const service = fixture(() => channel);
    for (const target of [
      { alias: "saved" },
      { alias: "remote" },
      { executionTargetId: profile.executionTargetId },
    ]) {
      const result = await Effect.runPromise(service.resolve({ ...remoteRequest, target }));
      expect(result).toMatchObject({
        status: "resolved",
        destination: {
          owner: {
            executionTargetId: profile.executionTargetId,
            hostIdentity: profile.hostIdentity,
            accountIdentity: channel.accountIdentity,
          },
        },
      });
    }
    let connected = true;
    const closing: WorkspaceRemoteMetadataChannel = {
      ...channel,
      inspect: (probe) => {
        connected = false;
        return channel.inspect(probe);
      },
    };
    const changed = fixture(() => (connected ? closing : undefined));
    expect(await Effect.runPromise(changed.resolve(remoteRequest))).toEqual({ status: "offline" });
  },
);

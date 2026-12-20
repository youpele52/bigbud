import { isDeepStrictEqual } from "node:util";
import { LOCAL_EXECUTION_TARGET_ID, type ProjectId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { WorkspaceDestinationOwner } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import { Effect, Layer, Option } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { RemoteAgentRuntimeOwners } from "../persistence/Layers/RemoteAgentRuntimeBindings.service.ts";
import { RemoteAgentRuntimeOwnersLive } from "../persistence/Layers/RemoteAgentRuntimeBindings.ts";
import {
  makeWorkspaceRemoteChannel,
  WorkspaceRemoteMetadataService,
} from "./WorkspaceRemoteChannel.ts";
import { makeSavedWorkspaceTarget } from "./WorkspaceRemoteTargets.ts";
import { WorkspaceRemoteMetadataLive } from "./WorkspaceRemoteMetadata.ts";
import {
  RemoteBackendProfiles,
  type RemoteBackendProfileRecord,
  type RemoteBackendProfilesShape,
} from "../persistence/Services/RemoteBackendProfiles.ts";
import { sha256Hex, workspaceModeOwnerId } from "../remote-backend/workspaceMode.record.ts";
import { parseSshExecutionTarget } from "../ssh/sshExecutionTarget.ts";
import { BackendInstance, type BackendInstanceShape } from "../startup/backendInstance.ts";
import type { WorkspaceDestinationInspector } from "./WorkspaceDestination.local.ts";
import { currentWorkspaceAccount, type WorkspaceAccount } from "./WorkspaceAccountIdentity.ts";
import {
  makeDestinationReferenceResolvers,
  type WorkspaceDestinationLookups,
  type WorkspaceDestinationSelection,
} from "./WorkspaceDestination.references.ts";
import {
  makeWorkspaceDestinationResolverLayer,
  type WorkspaceDestinationOwners,
  type WorkspaceDestinationResolver,
} from "./WorkspaceDestinationResolver.ts";

type Instance = Pick<BackendInstanceShape, "machineId" | "stateDir" | "nonce" | "assertHeld">;
type Profiles = Pick<RemoteBackendProfilesShape, "list" | "findByTarget">;

/** Pinned by the saved deployment and attested independently by the connected transport. */
export interface WorkspaceRemoteMetadataChannel {
  readonly pins: Pick<
    RemoteBackendProfileRecord,
    | "authorityId"
    | "keyEpoch"
    | "keyFingerprint"
    | "installationFingerprint"
    | "hostIdentity"
    | "executionTargetId"
    | "remoteHome"
  >;
  readonly accountIdentity: string;
  readonly bindingRevision: number;
  readonly inspect: WorkspaceDestinationInspector;
}

export interface WorkspaceDestinationOwnerOptions extends WorkspaceDestinationLookups {
  /** Only a currently authenticated, metadata-capable channel. Never provision or reconnect. */
  readonly currentRemote?: (
    executionTargetId: string,
  ) => WorkspaceRemoteMetadataChannel | undefined;
}

export function workspaceDestinationBackendId(instance: Pick<Instance, "machineId" | "stateDir">) {
  return instance.machineId && instance.stateDir
    ? workspaceModeOwnerId(instance.machineId, instance.stateDir)
    : null;
}

/** Linux/macOS owners use the effective `uid:`; a Windows owner uses its validated `sid:` (the
 * Windows owner is still refused by `ownerAttestation`, so it cannot attest a direct turn). */
export function localWorkspaceDestinationOwner(
  instance: Instance,
  account: WorkspaceAccount | null = currentWorkspaceAccount(),
): WorkspaceDestinationOwner | null {
  const backendId = workspaceDestinationBackendId(instance);
  if (!backendId || !instance.machineId || !instance.nonce || !account) return null;
  // Avoid publishing the lock token. Bind each lifetime to its own safe integer revision.
  const bindingRevision =
    Number.parseInt(sha256Hex(`workspace-owner\0${instance.nonce}`).slice(0, 12), 16) + 1;
  return Object.freeze({
    backendId,
    executionTargetId: LOCAL_EXECUTION_TARGET_ID,
    hostIdentity: instance.machineId,
    accountIdentity: account.accountIdentity,
    platform: account.platform,
    bindingRevision,
  });
}

const unavailable = () => "unavailable" as const;
const untrusted = Effect.fail("untrusted" as const);

export function makeWorkspaceDestinationOwners(
  instance: Instance,
  profiles: Profiles | undefined,
  { currentRemote, ...lookups }: WorkspaceDestinationOwnerOptions = {},
): WorkspaceDestinationOwners {
  const local = localWorkspaceDestinationOwner(instance);
  const verifyBackend = Effect.fn("WorkspaceDestinationOwners.verifyBackend")(function* () {
    if (!local || local.accountIdentity !== currentWorkspaceAccount()?.accountIdentity)
      return yield* Effect.fail(unavailable());
    yield* Effect.tryPromise({ try: () => instance.assertHeld(), catch: unavailable });
  });

  const verified = Effect.fn("WorkspaceDestinationOwners.verified")(function* (
    profile: RemoteBackendProfileRecord,
  ) {
    const { executionTargetId, hostIdentity } = profile;
    if (!local || !parseSshExecutionTarget(executionTargetId)) return yield* untrusted;
    const channel = currentRemote?.(executionTargetId);
    if (!channel) return yield* Effect.fail("offline" as const);
    const { pins, accountIdentity, bindingRevision } = channel;
    if (
      pins.executionTargetId !== executionTargetId ||
      pins.hostIdentity !== hostIdentity ||
      pins.keyFingerprint !== profile.keyFingerprint ||
      pins.keyEpoch !== profile.keyEpoch ||
      pins.authorityId !== profile.authorityId ||
      pins.installationFingerprint !== profile.installationFingerprint ||
      pins.remoteHome !== profile.remoteHome ||
      !accountIdentity.trim() ||
      !Number.isSafeInteger(bindingRevision) ||
      bindingRevision < 1
    )
      return yield* untrusted;
    // Deployed remote-backend profiles are Linux-only. Never infer platform from a path.
    if (
      profile.graphTarget !== "x86_64-unknown-linux-gnu" &&
      profile.graphTarget !== "aarch64-unknown-linux-gnu"
    )
      return yield* Effect.fail(unavailable());
    const owner: WorkspaceDestinationOwner = {
      backendId: local.backendId,
      executionTargetId,
      hostIdentity,
      accountIdentity,
      bindingRevision,
      platform: "linux",
    };
    return { owner, channel };
  });

  const byTarget = Effect.fn("WorkspaceDestinationOwners.byTarget")(function* (
    executionTargetId: string,
  ) {
    if (!profiles) return yield* Effect.fail(unavailable());
    const profile = yield* profiles
      .findByTarget(executionTargetId)
      .pipe(Effect.mapError(unavailable));
    if (!profile || profile.executionTargetId !== executionTargetId) return yield* untrusted;
    return yield* verified(profile);
  });

  const lookupRemote: WorkspaceDestinationOwners["lookupRemote"] = Effect.fn(
    "WorkspaceDestinationOwners.lookupRemote",
  )(function* (selector) {
    if ("executionTargetId" in selector)
      return [(yield* byTarget(selector.executionTargetId)).owner];
    if (!profiles) return yield* Effect.fail(unavailable());
    const records = yield* profiles.list().pipe(Effect.mapError(unavailable));
    if (records.length > 512) return yield* Effect.fail(unavailable());
    const alias = selector.alias.toLowerCase();
    const matches = records.filter(
      (row) =>
        row.label.toLowerCase() === alias ||
        parseSshExecutionTarget(row.executionTargetId)?.host.toLowerCase() === alias,
    );
    const [match] = matches;
    if (!match || matches.length !== 1) return yield* untrusted;
    return [(yield* verified(match)).owner];
  });

  const inspectRemote: WorkspaceDestinationInspector = Effect.fn(
    "WorkspaceDestinationOwners.inspectRemote",
  )(function* (probe) {
    const target = probe.owner.executionTargetId;
    const live = yield* byTarget(target);
    if (!isDeepStrictEqual(live.owner, probe.owner)) return yield* untrusted;
    const metadata = yield* live.channel.inspect(probe);
    const after = yield* byTarget(target);
    if (after.channel !== live.channel || !isDeepStrictEqual(after.owner, probe.owner))
      return yield* untrusted;
    return metadata;
  });
  return { ...lookups, local, verifyBackend, lookupRemote, inspectRemote };
}

/** No new identity, profile, connection or installation is created by this layer. */
export function makeWorkspaceDestinationOwnersLayer(
  options: WorkspaceDestinationOwnerOptions = {},
) {
  return Layer.unwrap(
    Effect.gen(function* () {
      const instance = yield* BackendInstance;
      const profiles = Option.getOrUndefined(yield* Effect.serviceOption(RemoteBackendProfiles));
      const owners = makeWorkspaceDestinationOwners(instance, profiles, options);
      const metadata = Option.getOrUndefined(
        yield* Effect.serviceOption(WorkspaceRemoteMetadataService),
      );
      if (!metadata || !owners.local || options.currentRemote)
        return makeWorkspaceDestinationResolverLayer(owners);
      const sql = yield* SqlClient.SqlClient;
      const bindings = yield* RemoteAgentRuntimeOwners;
      const channel = makeWorkspaceRemoteChannel({
        backendId: owners.local.backendId,
        saved: makeSavedWorkspaceTarget(sql),
        bindings,
        metadata,
      });
      yield* Effect.addFinalizer(() => Effect.sync(channel.close));
      return makeWorkspaceDestinationResolverLayer({ ...owners, ...channel });
    }),
  ).pipe(Layer.provide(RemoteAgentRuntimeOwnersLive));
}

export const WorkspaceDestinationResolverLive = makeWorkspaceDestinationOwnersLayer().pipe(
  Layer.provide(WorkspaceRemoteMetadataLive),
);

/** Supply server-held selections and aliases for this caller/turn only. Never pass attachments here. */
export function scopeWorkspaceDestinationResolver(
  resolver: typeof WorkspaceDestinationResolver.Service,
  scope: {
    readonly references?: readonly WorkspaceDestinationSelection[];
    readonly projectAliases?: readonly { readonly alias: string; readonly projectId: ProjectId }[];
  },
): typeof WorkspaceDestinationResolver.Service {
  const { references = [], projectAliases = [] } = scope;
  const overflow = references.length > 128 || projectAliases.length > 512;
  const snapshots = new Map<string, WorkspaceDestinationSelection | null>();
  const aliases = new Map<string, ProjectId[]>();
  if (!overflow) {
    for (const selection of references) {
      const { id } = selection.destination;
      snapshots.set(id, snapshots.has(id) ? null : structuredClone(selection));
    }
    for (const { alias, projectId } of projectAliases) {
      const key = alias.toLowerCase();
      const ids = aliases.get(key) ?? [];
      ids.push(projectId);
      aliases.set(key, ids);
    }
  }
  const scoped = makeDestinationReferenceResolvers({
    hostTarget: (alias) => Effect.map(resolver.resolveOwner({ alias }), (o) => o.executionTargetId),
    search: resolver.search,
    resolve: resolver.resolve,
    revalidate: resolver.revalidate,
    lookupReference: (id) => Effect.sync(() => structuredClone(snapshots.get(id) ?? null)),
    lookupProjectAliases: (alias) =>
      overflow
        ? Effect.fail(unavailable())
        : Effect.succeed(aliases.get(alias.toLowerCase()) ?? []),
  });
  return { ...resolver, ...scoped };
}

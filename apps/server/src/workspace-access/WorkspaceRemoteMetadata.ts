import { randomUUID } from "node:crypto";
import { Effect, Layer } from "effect";
import type { WorkspaceDestinationProbe } from "./WorkspaceDestination.local.ts";
import { destinationPath, matchesDestinationPath } from "./WorkspaceDestination.paths.ts";
import {
  WorkspaceRemoteMetadataService,
  type WorkspaceRemoteMetadata,
} from "./WorkspaceRemoteChannel.ts";
import type { WorkspaceRemoteLease } from "./WorkspaceRemoteLease.ts";

interface MeasurePins {
  readonly rootIdentity: string;
  readonly leafIdentity: string;
}
type MeasureProbe = WorkspaceDestinationProbe & MeasurePins & { readonly scope: "file" };

const untrusted = Effect.fail("untrusted" as const);
const offline = Effect.fail("offline" as const);
const unavailable = Effect.fail("unavailable" as const);
const objectIdentity = /^\d{1,20}:[1-9]\d{0,19}:[1-9]\d{0,38}$/;

/** Never send a path on the first exchange. Only an authenticated agent can supply
 * the host and effective account pinned into the subsequent scoped request. */
const exchange = Effect.fn("WorkspaceRemoteMetadata.exchange")(function* (
  lease: WorkspaceRemoteLease,
  probe?: WorkspaceDestinationProbe,
  measure?: MeasurePins,
) {
  const { connection, agentEpoch, platform = "linux" } = lease;
  if (
    !lease.current() ||
    !connection.supportsCapability("workspace.scoped-only") ||
    !connection.supportsCapability("workspace.scoped-metadata", measure ? 1 : 0)
  )
    return yield* offline;
  if (
    probe &&
    (probe.owner.platform !== platform ||
      destinationPath(probe.path, platform) !== probe.path ||
      Buffer.byteLength(probe.path) > 4095)
  )
    return yield* unavailable;
  const requestId = randomUUID();
  const response = yield* Effect.tryPromise({
    try: (signal) =>
      connection.request(
        {
          type: "scopedMetadataRequest",
          value: {
            requestId,
            agentEpoch,
            hostIdentity: probe?.owner.hostIdentity ?? "",
            accountIdentity: probe?.owner.accountIdentity ?? "",
            scope: probe?.scope ?? "",
            path: probe?.path ?? "",
            ...(measure ? { measure } : {}),
          },
        },
        (frame) => frame.type === "scopedMetadataResponse" && frame.value.requestId === requestId,
        AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      ),
    catch: () => "offline" as const,
  });
  if (!lease.current()) return yield* offline;
  if (response.type !== "scopedMetadataResponse" || response.value.requestId !== requestId)
    return yield* untrusted;
  const data = response.value;
  if (data.errorCode) return yield* unavailable;
  if (
    data.agentEpoch !== agentEpoch ||
    data.platform !== platform ||
    data.scope !== (probe?.scope ?? "") ||
    (measure === undefined) !== (data.measurement === undefined)
  )
    return yield* untrusted;
  return data;
});

const measure = Effect.fn("WorkspaceRemoteMetadata.measure")(function* (
  lease: WorkspaceRemoteLease,
  probe: MeasureProbe,
) {
  const { rootIdentity, leafIdentity } = probe;
  if (
    probe.scope !== "file" ||
    !objectIdentity.test(rootIdentity) ||
    !objectIdentity.test(leafIdentity)
  )
    return yield* unavailable;
  yield* lease.check();
  const { metadata, measurement } = yield* observe(lease, probe, { rootIdentity, leafIdentity });
  if (
    metadata.rootIdentity !== rootIdentity ||
    metadata.leafIdentity !== leafIdentity ||
    !measurement
  )
    return yield* untrusted;
  const { sizeBytes } = measurement;
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0 || sizeBytes > 64 * 1024)
    return yield* untrusted;
  yield* lease.check();
  return sizeBytes;
});

export const workspaceRemoteMetadata: WorkspaceRemoteMetadata & {
  readonly measure: typeof measure;
} = {
  measure,
  identity: Effect.fn("WorkspaceRemoteMetadata.identity")(function* (lease) {
    const result = yield* exchange(lease);
    if (
      result.canonicalRoot ||
      result.rootIdentity ||
      result.leaf ||
      result.leafIdentity ||
      result.absent
    )
      return yield* untrusted;
    return {
      platform: lease.platform ?? "linux",
      hostIdentity: result.hostIdentity,
      accountIdentity: result.accountIdentity,
    };
  }),
  inspect: Effect.fn("WorkspaceRemoteMetadata.inspect")(function* (lease, probe) {
    return (yield* observe(lease, probe)).metadata;
  }),
};

const observe = Effect.fn("WorkspaceRemoteMetadata.observe")(function* (
  lease: WorkspaceRemoteLease,
  probe: WorkspaceDestinationProbe,
  pins?: MeasurePins,
) {
  const { owner, scope, path } = probe;
  const data = yield* exchange(lease, probe, pins);
  if (
    owner.hostIdentity !== data.hostIdentity ||
    owner.accountIdentity !== data.accountIdentity ||
    !objectIdentity.test(data.rootIdentity) ||
    (data.absent
      ? scope !== "file" || data.leafIdentity !== ""
      : !objectIdentity.test(data.leafIdentity)) ||
    (scope === "file" ? !data.leaf : !!data.leaf)
  )
    return yield* untrusted;
  const metadata = {
    owner,
    scope,
    canonicalRoot: data.canonicalRoot,
    rootIdentity: data.rootIdentity,
    suffix: data.leaf ? [data.leaf] : [],
    leafIdentity: data.absent ? null : data.leafIdentity,
  };
  if (!matchesDestinationPath(metadata, path)) return yield* untrusted;
  return { metadata, measurement: data.measurement };
});

export const WorkspaceRemoteMetadataLive = Layer.succeed(
  WorkspaceRemoteMetadataService,
  workspaceRemoteMetadata,
);

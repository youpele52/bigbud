import { primaryAgentListings, listWorkspaceAgents } from "./Runtime.agents.ts";
import { withModeCache } from "../../providerModeCache.ts";
import { discoveredModeGroups } from "../../providerModeDiscovery.ts";
import { Effect } from "effect";
import type { ServerProvider } from "@bigbud/contracts";
import type { ServerProviderShape } from "../../Services/ServerProvider.ts";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import { buildServerProvider } from "../../providerSnapshot.ts";
import { makeProviderSnapshotStore } from "../../providerSnapshot.store.ts";
import { V2_LOCAL_TOOL_LIMITATION } from "./Runtime.policy.ts";
import { normalizeV2Catalog } from "./Catalog.ts";
import { makeV2PublicCatalogLoader, mergeV2Catalogs } from "./Catalog.public.ts";
import { readV2NativeCatalog } from "./Catalog.native.ts";
import { readCachedV2WorkspaceCatalog } from "./Catalog.workspace.ts";
import { v2Request } from "./Client.ts";
import type { V2DevelopmentConfig } from "./Development.config.ts";
import type { OpencodeV2Runtime } from "./Runtime.ts";
import type { V2ProcessLease } from "./ServerManager.ts";
import { assertDevelopmentVersion, OPENCODE_V2_CLIENT_VERSION } from "./Compatibility.ts";
import { assertV2OwnedVersion } from "./Compatibility.owned.ts";
import {
  assertV2SharedQualifiedVersion,
  isV2SharedUpdateRecommended,
  V2_RECOMMENDED_RUNTIME_VERSION,
} from "./SharedService.compatibility.ts";
import { V2SharedServiceError } from "./SharedService.errors.ts";
import { currentV2RequestContext } from "./Client.guard.ts";
import { v2CallerContextEntry, v2Promise } from "./Client.guard.async.ts";
import { opencodeUpdateAdvice } from "@bigbud/shared/opencodeAdvisory";
import { opencodeAgentSystemHash } from "../../opencodeAgentSource.ts";
import {
  v2SharedDiscoveryFailure,
  type V2DiscoveryPhase,
} from "./Development.provider.diagnostics.ts";

/** Discovery and execution share one manager/client/hub; lease auth is not model credential proof. */
export const makeV2DevelopmentProvider = Effect.fn("makeV2DevelopmentProvider")(function* (
  runtime: OpencodeV2Runtime,
  config: V2DevelopmentConfig,
  application = false,
  loadPublicCatalog = makeV2PublicCatalogLoader(),
) {
  const settings = yield* ServerSettingsService;
  let lease: V2ProcessLease | undefined;
  let pending: Promise<ServerProvider> | undefined;
  let closed = false;
  let lastModels: ServerProvider["models"] = [];
  // Remote V2 workspaces require the shared native service (Application.targets.remote.ts), so
  // every non-shared snapshot opts out regardless of its health.
  const shared = Boolean(config.process.sharedService);
  // Owner-selected SSH runtimes are stable-2.x targets verified by their live contract.
  const remoteOwned = !config.process.sharedService && config.process.runtimeTargetId !== "local";
  const remoteWorkspaceSupport = config.process.sharedService
    ? {}
    : { supportsLocalRuntimeRemoteWorkspace: false };
  const probe = async (enabled: boolean): Promise<ServerProvider> => {
    const started = performance.now();
    let version: string | undefined;
    let phase: V2DiscoveryPhase = "connection";
    try {
      if (closed) throw new Error("V2 discovery is closed.");
      if (lease && !lease.process.isRunning()) {
        await lease.release();
        lease = undefined;
      }
      lease ??= await runtime.options.manager.acquire(config.process);
      if (closed) {
        await lease.release();
        lease = undefined;
        throw new Error("V2 late discovery disposed.");
      }
      phase = "server.info";
      const info = await v2Request("server.info", (signal) =>
        lease!.process.client.server.info({ signal }),
      );
      version = info.version;
      if (config.process.sharedService) assertV2SharedQualifiedVersion(info.version);
      else if (remoteOwned) assertV2OwnedVersion(info.version);
      else assertDevelopmentVersion(info.version);
      phase = "model.list";
      const catalog = await readV2NativeCatalog(lease.process.client, config.workspace, {
        isClosed: () => closed,
      });
      phase = "provider.list";
      const providers = await v2Request("provider.list", (signal) =>
        lease!.process.client.provider.list(
          { location: { directory: config.workspace } },
          { signal },
        ),
      );
      phase = "catalog normalization";
      const nativeModels = normalizeV2Catalog(catalog, config.workspace, providers);
      // Release qualification evidence is not a readiness gate; only an outdated service warns.
      const outdated = shared && isV2SharedUpdateRecommended(info.version);
      phase = "integration.list";
      const integrations = shared
        ? await v2Request("integration.list", (signal) =>
            lease!.process.client.integration.list(
              { location: { directory: config.workspace } },
              { signal },
            ),
          )
        : undefined;
      const connected = integrations?.data.filter((integration) =>
        integration.connections.some((connection) => connection.status?.status !== "needs_auth"),
      );
      phase = "agent.list";
      const agents = shared
        ? await listWorkspaceAgents(lease.process.client, config.workspace)
        : undefined;
      phase = "skill.list";
      const skills = shared
        ? await v2Request("skill.list", (signal) =>
            lease!.process.client.skill.list(
              { location: { directory: config.workspace } },
              { signal },
            ),
          )
        : undefined;
      phase = "inventory bounds";
      if (
        (agents?.data.length ?? 0) > 1000 ||
        (skills?.data.length ?? 0) > 2000 ||
        (integrations?.data.length ?? 0) > 1000
      )
        throw new Error("V2 native inventory bound exceeded.");
      phase = "public catalog";
      const publicCatalog = await loadPublicCatalog();
      const models = mergeV2Catalogs(
        publicCatalog.models,
        nativeModels,
        new Map(providers.data.map(({ id, name }) => [id, name])),
      );
      currentV2RequestContext()?.permit.assertCurrent();
      lastModels = models;
      const catalogMessage = publicCatalog.stale
        ? "Full catalog refresh failed; showing the last good catalog and current native models. Retry after 30 seconds. "
        : "";
      return {
        ...buildServerProvider({
          provider: "opencodeV2",
          enabled,
          checkedAt: new Date().toISOString(),
          models,
          probe: {
            installed: true,
            version: info.version,
            status: shared && nativeModels.length && !outdated ? "ready" : "warning",
            auth: connected?.length
              ? {
                  status: "authenticated",
                  label: connected
                    .map(({ name }) => name)
                    .slice(0, 4)
                    .join(", "),
                }
              : { status: "unknown" },
            message: shared
              ? [
                  nativeModels.length
                    ? "Connected to your native OpenCode service."
                    : "No native models are available. Connect a provider in OpenCode; bigbud detects account changes automatically.",
                  outdated
                    ? opencodeUpdateAdvice(info.version, V2_RECOMMENDED_RUNTIME_VERSION)
                    : "",
                ]
                  .filter(Boolean)
                  .join(" ")
              : remoteOwned
                ? `${catalogMessage}Connected to OpenCode on this remote target; accounts are not verified by browsing.`
                : `${catalogMessage}Configure a provider in the isolated profile; accounts are not verified by browsing. ${V2_LOCAL_TOOL_LIMITATION}`,
          },
        }),
        ...(!application ? { developmentOnly: true } : {}),
        ...remoteWorkspaceSupport,
        ...(outdated ? { runtimeUpdateRecommended: V2_RECOMMENDED_RUNTIME_VERSION } : {}),
        ...(agents
          ? {
              modeGroups: discoveredModeGroups("opencodeV2", {
                agent: primaryAgentListings(agents.data),
              }),
              nativeAgents: agents.data
                .filter(({ hidden }) => !hidden)
                // oxlint-disable-next-line no-map-spread -- copy-on-write required; inputs are native/cached snapshots
                .map(({ id, name, description, system, mode }) => ({
                  mode,
                  id,
                  name,
                  ...(description ? { description } : {}),
                  ...(system?.trim() ? { systemPromptHash: opencodeAgentSystemHash(system) } : {}),
                })),
            }
          : {}),
        ...(skills
          ? {
              // oxlint-disable-next-line no-map-spread -- copy-on-write required; inputs are native/cached snapshots
              skills: skills.data.map(({ name, path, description }) => ({
                name,
                path,
                enabled: true,
                ...(description ? { description } : {}),
              })),
            }
          : {}),
        modelDiscovery: {
          status: publicCatalog.stale ? "unavailable" : "live",
          source: "opencode-v2-native+models.opencode.ai",
          version: info.version,
          durationMs: Math.round(performance.now() - started),
        },
        turnControl: {
          nativeSteer: false,
          interruptTarget: "current-session",
          activeTurnInspection: "best-effort",
          continuation: false,
        },
      };
    } catch (error) {
      if (version && !lastModels.length) lastModels = (await loadPublicCatalog()).models;
      return {
        ...buildServerProvider({
          provider: "opencodeV2",
          enabled,
          checkedAt: new Date().toISOString(),
          // oxlint-disable-next-line no-map-spread -- copy-on-write required; inputs are native/cached snapshots
          models: lastModels.map((model) => ({
            ...model,
            availability: "requires-setup" as const,
          })),
          probe: {
            installed: version !== undefined,
            version:
              version ?? (error instanceof V2SharedServiceError ? (error.version ?? null) : null),
            status: "warning",
            auth: { status: "unknown" },
            message: config.process.sharedService
              ? v2SharedDiscoveryFailure(phase, config.workspace, error)
              : remoteOwned
                ? "V2 remote readiness failed. Check the OpenCode executable and configuration on this target. No local fallback was attempted."
                : `V2 readiness failed. Check the executable, isolated development runtime ${OPENCODE_V2_CLIENT_VERSION}, and isolated profile. No fallback was attempted.`,
          },
        }),
        ...(!application ? { developmentOnly: true } : {}),
        ...remoteWorkspaceSupport,
      };
    }
  };
  const isEnabled = settings.getSettings.pipe(
    Effect.map((value) => value.providers.opencodeV2.enabled),
    Effect.orElseSucceed(() => false),
  );
  const disabledSnapshot = () => ({
    ...buildServerProvider({
      provider: "opencodeV2" as const,
      enabled: false,
      checkedAt: new Date().toISOString(),
      models: [],
      probe: {
        installed: false,
        version: null,
        status: "warning",
        auth: { status: "unknown" },
        message: "OpenCode v2 is disabled in bigbud settings.",
      },
    }),
    ...(!application ? { developmentOnly: true } : {}),
    ...remoteWorkspaceSupport,
  });
  const initiallyEnabled = yield* isEnabled;
  const snapshots = yield* makeProviderSnapshotStore(
    initiallyEnabled
      ? {
          ...disabledSnapshot(),
          enabled: true,
          status: "warning",
          initialProbeComplete: false,
          message: "Checking OpenCode v2 availability...",
        }
      : disabledSnapshot(),
  );
  const refresh = Effect.gen(function* () {
    const enabled = yield* isEnabled;
    const enterCaller = yield* v2CallerContextEntry;
    let snapshot: ServerProvider = enabled
      ? yield* v2Promise(() => {
          pending ??= runtime
            .authorized(() => probe(enabled))
            .finally(() => {
              pending = undefined;
            });
          return pending;
        })
      : disabledSnapshot();
    if (!(yield* isEnabled)) snapshot = disabledSnapshot();
    if (shared)
      snapshot = yield* withModeCache(
        { workspace: config.workspace, target: config.process.runtimeTargetId },
        snapshot,
      );
    yield* snapshots.publish(
      snapshot,
      enterCaller(() => currentV2RequestContext()?.permit.assertCurrent),
    );
    return snapshot;
  });
  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      closed = true;
      await pending;
      await lease?.release();
      lease = undefined;
    }),
  );
  if (initiallyEnabled && !application) yield* refresh.pipe(Effect.forkScoped);
  return {
    getSnapshot: snapshots.getSnapshot,
    getWorkspaceModels: (directory: string) =>
      !closed && lease?.process.isRunning() && config.process.sharedService
        ? readCachedV2WorkspaceCatalog(
            lease.process.client,
            config.process.sharedService,
            directory,
          )
        : undefined,
    refresh,
    refreshWithRecovery: () => refresh,
    streamChanges: snapshots.streamChanges,
  } satisfies ServerProviderShape;
});

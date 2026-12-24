import { discoveredModeGroups } from "../../providerModeDiscovery.ts";
/**
 * Antigravity provider snapshot service (plan Phase 3, provider snapshot behaviour 1–7).
 *
 * - Disabled: reported at once, nothing spawned.
 * - Every check runs the cheap probe (`agy --version`, `agy acp --help`) and the version gate.
 * - Model discovery runs only at start, when enabled or settings change, and on a manual
 *   refresh — never on the periodic refresh, and never automatically while signed out.
 * - A failed discovery is a warning that keeps the last good catalog.
 * - Live sessions refine the catalog through `observeSessionConfigOptions`.
 *
 * Structure follows `Layers/Devin/Provider.ts`; Muse's `Provider.ts` for the optional seam.
 *
 * @module AntigravityProvider
 */
import type { AntigravitySettings } from "@bigbud/contracts";
import { Cause, Effect, Equal, Exit, FileSystem, Layer, Option, Path, Ref, Stream } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { ServerConfig } from "../../../startup/config.ts";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import { makeManagedServerProvider } from "../../makeManagedServerProvider.ts";
import { makeProviderEffortCacheDecorator } from "../../providerEffortCache.ts";
import { AntigravityProvider } from "../../Services/Antigravity/Provider.ts";
import { isAntigravitySignInRequiredError } from "../../acp/AntigravityAcpSupport.ts";
import { resolveAntigravityProfileDirectory } from "../../acp/AntigravityAcpSupport.env.ts";
import { discoverAntigravityModels } from "./Provider.discovery.ts";
import {
  buildAntigravityServerModels,
  EMPTY_ANTIGRAVITY_CATALOG,
  mergeAntigravityLiveConfigOptions,
  type AntigravityModelCatalog,
} from "./Provider.models.ts";
import { probeAntigravityCli, runAntigravityCommand } from "./Provider.probe.ts";
import {
  antigravityVersionOf,
  buildAntigravityProviderSnapshot,
  buildCheckingAntigravitySnapshot,
  buildDisabledAntigravitySnapshot,
  type AntigravityAuthState,
} from "./Provider.snapshot.ts";
import {
  ANTIGRAVITY_DISCOVERY_TIMEOUT_MS,
  ANTIGRAVITY_REFRESH_INTERVAL,
  PROVIDER,
} from "./Provider.shared.ts";

export interface AntigravityProviderState {
  readonly catalog: AntigravityModelCatalog;
  readonly hasCatalog: boolean;
  /** Settings the last discovery ran with; a change triggers a new discovery. */
  readonly discoveredFor: string | undefined;
  readonly auth: AntigravityAuthState;
  readonly discoveryWarning: string | undefined;
  /** Set by a manual refresh; consumed by the next check. */
  readonly discoveryRequested: boolean;
}

export const INITIAL_ANTIGRAVITY_PROVIDER_STATE: AntigravityProviderState = {
  catalog: EMPTY_ANTIGRAVITY_CATALOG,
  hasCatalog: false,
  discoveredFor: undefined,
  auth: "unknown",
  discoveryWarning: undefined,
  discoveryRequested: false,
};

export function shouldDiscoverAntigravityModels(
  state: AntigravityProviderState,
  settingsKey: string,
): boolean {
  if (state.discoveryRequested) return true;
  // G4: never retry automatically while the last known state is signed out.
  if (state.auth === "unauthenticated") return false;
  // A failed attempt also records `discoveredFor`, so the periodic check never retries it:
  // only a manual refresh or a settings change rediscovers.
  return state.discoveredFor !== settingsKey;
}

export interface AntigravityProviderCheckDeps {
  readonly stateRef: Ref.Ref<AntigravityProviderState>;
  readonly probe: (binaryPath: string) => ReturnType<typeof probeAntigravityCli>;
  readonly discover: (
    settings: AntigravitySettings,
  ) => Effect.Effect<AntigravityModelCatalog, unknown>;
  readonly platform?: NodeJS.Platform;
}

export const checkAntigravityProviderStatus = Effect.fn("checkAntigravityProviderStatus")(
  function* (settings: AntigravitySettings, deps: AntigravityProviderCheckDeps) {
    const checkedAt = new Date().toISOString();
    if (!settings.enabled) return buildDisabledAntigravitySnapshot(checkedAt);

    const probe = yield* deps.probe(settings.binaryPath);
    const versionStatus = probe._tag === "ok" ? antigravityVersionOf(probe).status : undefined;
    const settingsKey = JSON.stringify(settings);
    const before = yield* Ref.get(deps.stateRef);
    if (
      probe._tag === "ok" &&
      versionStatus !== "unsupported" &&
      shouldDiscoverAntigravityModels(before, settingsKey)
    ) {
      const exit = yield* Effect.exit(
        deps.discover(settings).pipe(Effect.timeoutOption(ANTIGRAVITY_DISCOVERY_TIMEOUT_MS)),
      );
      yield* Ref.update(deps.stateRef, (state): AntigravityProviderState => {
        const next = { ...state, discoveryRequested: false, discoveredFor: settingsKey };
        if (Exit.isSuccess(exit) && Option.isSome(exit.value)) {
          return {
            ...next,
            catalog: exit.value.value,
            hasCatalog: true,
            auth: "authenticated",
            discoveryWarning: undefined,
          };
        }
        if (Exit.isSuccess(exit)) {
          return {
            ...next,
            discoveryWarning: `Antigravity model discovery timed out after ${ANTIGRAVITY_DISCOVERY_TIMEOUT_MS / 1000}s; the last known models are kept.`,
          };
        }
        const error = Cause.squash(exit.cause);
        return isAntigravitySignInRequiredError(error)
          ? { ...next, auth: "unauthenticated", discoveryWarning: undefined }
          : {
              ...next,
              discoveryWarning:
                "Antigravity model discovery failed; the last known models are kept.",
            };
      });
      if (Exit.isFailure(exit)) {
        yield* Effect.logWarning("Antigravity model discovery failed", {
          cause: Cause.pretty(exit.cause),
        });
      }
    }
    const state = yield* Ref.get(deps.stateRef);
    return {
      ...buildAntigravityProviderSnapshot({
        checkedAt,
        probe,
        catalog: state.catalog,
        auth: state.auth,
        discoveryWarning: state.discoveryWarning,
        ...(deps.platform ? { platform: deps.platform } : {}),
      }),
      modeGroups: discoveredModeGroups("antigravity", { mode: state.catalog.modes ?? [] }),
    };
  },
);

export const AntigravityProviderLive = Layer.effect(
  AntigravityProvider,
  Effect.gen(function* () {
    const serverSettings = yield* ServerSettingsService;
    const serverConfig = yield* ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const stateRef = yield* Ref.make(INITIAL_ANTIGRAVITY_PROVIDER_STATE);
    const profileDirectory = resolveAntigravityProfileDirectory(serverConfig.stateDir);
    const getSettings = serverSettings.getSettings.pipe(
      Effect.map((settings) => settings.providers.antigravity),
      Effect.orDie,
    );
    const decorateSnapshot = makeProviderEffortCacheDecorator<AntigravitySettings>({
      provider: PROVIDER,
      stateDir: serverConfig.stateDir,
      workspaceFingerprint: serverConfig.cwd,
      fileSystem,
      path,
      executionIdentity: (settings) => settings.binaryPath,
      configFingerprint: (settings) => JSON.stringify(settings),
    });
    const deps: AntigravityProviderCheckDeps = {
      stateRef,
      probe: (binaryPath) =>
        probeAntigravityCli(binaryPath, (binary, args) =>
          runAntigravityCommand(binary, args).pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          ),
        ),
      discover: (settings) =>
        discoverAntigravityModels({
          binaryPath: settings.binaryPath,
          profileDirectory,
          childProcessSpawner: spawner,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
    };
    const managed = yield* makeManagedServerProvider<AntigravitySettings>({
      getSettings,
      streamSettings: serverSettings.streamChanges.pipe(
        Stream.map((settings) => settings.providers.antigravity),
      ),
      haveSettingsChanged: (previous, next) => !Equal.equals(previous, next),
      initialSnapshot: (settings) => buildCheckingAntigravitySnapshot(settings),
      checkProvider: getSettings.pipe(
        Effect.flatMap((settings) => checkAntigravityProviderStatus(settings, deps)),
      ),
      // Discovery is bounded at 90 s; leave room for the probe steps around it.
      probeTimeout: "120 seconds",
      decorateSnapshot,
      refreshInterval: ANTIGRAVITY_REFRESH_INTERVAL,
    });
    const requestDiscovery = Ref.update(stateRef, (state) => ({
      ...state,
      discoveryRequested: true,
    }));
    const republish = (update: (state: AntigravityProviderState) => AntigravityProviderState) =>
      Ref.modify(stateRef, (state) => {
        const next = update(state);
        return [next !== state, next] as const;
      });
    return AntigravityProvider.of({
      ...managed,
      refresh: requestDiscovery.pipe(Effect.andThen(managed.refresh)),
      refreshWithRecovery: (options) =>
        (options.trigger === "manual" ? requestDiscovery : Effect.void).pipe(
          Effect.andThen(managed.refreshWithRecovery(options)),
        ),
      get streamChanges() {
        return managed.streamChanges;
      },
      // Republish (cheap probe, no discovery) only when the visible catalog or account changed.
      observeSessionConfigOptions: (configOptions) =>
        republish((state) => {
          const catalog = mergeAntigravityLiveConfigOptions(state.catalog, configOptions);
          const same =
            state.auth === "authenticated" &&
            JSON.stringify(buildAntigravityServerModels(catalog)) ===
              JSON.stringify(buildAntigravityServerModels(state.catalog));
          return same ? state : { ...state, catalog, hasCatalog: true, auth: "authenticated" };
        }).pipe(
          Effect.flatMap((changed) => (changed ? managed.refresh : Effect.void)),
          Effect.asVoid,
        ),
      reportSignInRequired: republish((state) =>
        state.auth === "unauthenticated" ? state : { ...state, auth: "unauthenticated" },
      ).pipe(
        Effect.flatMap((changed) => (changed ? managed.refresh : Effect.void)),
        Effect.asVoid,
      ),
    });
  }),
);

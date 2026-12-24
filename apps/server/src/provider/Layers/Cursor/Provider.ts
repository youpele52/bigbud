import {
  acpListings,
  discoveredModeGroups,
  type ModeListings,
} from "../../providerModeDiscovery.ts";
import type { CursorSettings, ServerProvider, ServerSettingsError } from "@bigbud/contracts";
import {
  Cause,
  Effect,
  Equal,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  Result,
  Stream,
} from "effect";
import { ChildProcessSpawner } from "effect/process";

import {
  buildServerProvider,
  collectStreamAsString,
  isCommandMissingCause,
  providerModelsFromSettings,
  type CommandResult,
} from "../../providerSnapshot.ts";
import { makeManagedServerProvider } from "../../makeManagedServerProvider.ts";
import { makeProviderEffortCacheDecorator } from "../../providerEffortCache.ts";
import { CursorProvider } from "../../Services/Cursor/Provider.ts";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import { ServerConfig } from "../../../startup/config.ts";
import { readCursorHostUsageLimits, withCursorHostUsageLimits } from "./Provider.usageLimits.ts";
import {
  ABOUT_TIMEOUT_MS,
  buildCursorProviderSnapshot,
  isCursorAboutJsonFormatUnsupported,
  parseCursorAboutOutput,
} from "./Provider.about.ts";
import {
  discoverCursorModelCapabilitiesViaAcp,
  discoverCursorModelsViaAcp,
} from "./Provider.discovery.ts";
import { hasCursorModelCapabilities } from "./Provider.config.ts";
import {
  type CursorHost,
  DEFAULT_CURSOR_HOST,
  detectCursorHostFromVersion,
  rememberCursorHost,
} from "./Provider.host.ts";
import {
  CURSOR_ACP_MODEL_DISCOVERY_TIMEOUT_MS,
  CURSOR_REFRESH_INTERVAL,
  EMPTY_CAPABILITIES,
  getCursorFallbackModels,
  PROVIDER,
} from "./Provider.shared.ts";

export { CURSOR_PARAMETERIZED_MODEL_PICKER_CAPABILITIES } from "./Provider.shared.ts";
export {
  buildCursorCapabilitiesFromConfigOptions,
  buildCursorDiscoveredModelsFromConfigOptions,
  resolveCursorAcpBaseModelId,
  resolveCursorAcpConfigUpdates,
} from "./Provider.config.ts";
import { makeShellSafeCommand } from "@bigbud/shared/windowsShellCommand";
export { buildCursorProviderSnapshot, parseCursorAboutOutput } from "./Provider.about.ts";
export { discoverCursorModelsViaAcp } from "./Provider.discovery.ts";
export { discoverCursorModelCapabilitiesViaAcp } from "./Provider.discovery.ts";
export { hasCursorModelCapabilities } from "./Provider.config.ts";
export { getCursorFallbackModels } from "./Provider.shared.ts";

function buildInitialCursorProviderSnapshot(cursorSettings: CursorSettings): ServerProvider {
  const checkedAt = new Date().toISOString();
  const models = getCursorFallbackModels(cursorSettings);

  if (!cursorSettings.enabled) {
    return buildServerProvider({
      provider: PROVIDER,
      enabled: false,
      checkedAt,
      models,
      probe: {
        installed: false,
        version: null,
        status: "warning",
        auth: { status: "unknown" },
        message: "Grok Build is disabled in bigbud settings.",
      },
    });
  }

  return buildServerProvider({
    provider: PROVIDER,
    enabled: true,
    checkedAt,
    models,
    probe: {
      installed: true,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: "Checking Grok Build availability...",
    },
  });
}

const runCursorCommand = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const cursorSettings = yield* Effect.service(ServerSettingsService).pipe(
      Effect.flatMap((service) => service.getSettings),
      Effect.map((settings) => settings.providers.cursor),
    );
    const command = makeShellSafeCommand(cursorSettings.binaryPath, [...args], {});

    const child = yield* spawner.spawn(command);
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        collectStreamAsString(child.stdout),
        collectStreamAsString(child.stderr),
        child.exitCode.pipe(Effect.map(Number)),
      ],
      { concurrency: "unbounded" },
    );

    return { stdout, stderr, code: exitCode } satisfies CommandResult;
  }).pipe(Effect.scoped);

const runCursorAboutCommand = Effect.gen(function* () {
  const jsonResult = yield* runCursorCommand(["about", "--format", "json"]);
  if (!isCursorAboutJsonFormatUnsupported(jsonResult)) {
    return jsonResult;
  }
  return yield* runCursorCommand(["about"]);
});

/** Grok rejects `-e` (plan L6), so a configured endpoint is ignored there and called out. */
export function cursorHostWarning(
  host: CursorHost,
  cursorSettings: CursorSettings,
  discoveryWarning: string | undefined,
): string | undefined {
  const endpointWarning =
    host === "grok-unified" && cursorSettings.apiEndpoint.trim()
      ? "The API endpoint setting applies to the legacy Cursor CLI only; Grok Build ignores it."
      : undefined;
  return [endpointWarning, discoveryWarning].filter(Boolean).join(" ") || undefined;
}

export const checkCursorProviderStatus = Effect.fn("checkCursorProviderStatus")(
  function* (): Effect.fn.Return<
    ServerProvider,
    ServerSettingsError,
    ChildProcessSpawner.ChildProcessSpawner | ServerSettingsService
  > {
    const cursorSettings = yield* Effect.service(ServerSettingsService).pipe(
      Effect.flatMap((service) => service.getSettings),
      Effect.map((settings) => settings.providers.cursor),
    );
    const checkedAt = new Date().toISOString();
    const fallbackModels = getCursorFallbackModels(cursorSettings);

    if (!cursorSettings.enabled) {
      return buildServerProvider({
        provider: PROVIDER,
        enabled: false,
        checkedAt,
        models: fallbackModels,
        probe: {
          installed: false,
          version: null,
          status: "warning",
          auth: { status: "unknown" },
          message: "Grok Build is disabled in bigbud settings.",
        },
      });
    }

    const aboutProbe = yield* runCursorAboutCommand.pipe(
      Effect.timeoutOption(ABOUT_TIMEOUT_MS),
      Effect.result,
    );

    if (Result.isFailure(aboutProbe)) {
      const error = aboutProbe.failure;
      return buildServerProvider({
        provider: PROVIDER,
        enabled: cursorSettings.enabled,
        checkedAt,
        models: fallbackModels,
        probe: {
          installed: !isCommandMissingCause(error),
          version: null,
          status: "error",
          auth: { status: "unknown" },
          message: isCommandMissingCause(error)
            ? "Grok Build CLI (`grok`, or the legacy Cursor `agent`) is not installed or not on PATH."
            : `Failed to execute Grok Build CLI health check: ${error instanceof Error ? error.message : String(error)}.`,
        },
      });
    }

    if (Option.isNone(aboutProbe.success)) {
      return buildServerProvider({
        provider: PROVIDER,
        enabled: cursorSettings.enabled,
        checkedAt,
        models: fallbackModels,
        probe: {
          installed: true,
          version: null,
          status: "error",
          auth: { status: "unknown" },
          message: "Grok Build CLI is installed but timed out while running `about`.",
        },
      });
    }

    const parsed = parseCursorAboutOutput(aboutProbe.success.value);
    const aboutHost = detectCursorHostFromVersion(parsed.version);
    const host = aboutHost ?? DEFAULT_CURSOR_HOST;
    // Sessions for this binary then start without their own `--version` probe.
    if (aboutHost) yield* rememberCursorHost(cursorSettings.binaryPath, aboutHost);
    let discoveredModels =
      Option.none<ReadonlyArray<import("@bigbud/contracts").ServerProviderModel>>();
    let listings: ModeListings = {};
    let discoveryWarning: string | undefined;
    if (parsed.auth.status !== "unauthenticated") {
      const discoveryExit = yield* Effect.exit(
        discoverCursorModelsViaAcp(cursorSettings, host, (state) => {
          listings = acpListings(state);
        }).pipe(Effect.timeoutOption(CURSOR_ACP_MODEL_DISCOVERY_TIMEOUT_MS)),
      );
      if (Exit.isFailure(discoveryExit)) {
        const prettyCause = Cause.pretty(discoveryExit.cause);
        yield* Effect.logWarning("Cursor ACP model discovery failed", {
          cause: prettyCause,
        });
        discoveryWarning = "Grok Build model discovery failed. Check server logs for details.";
      } else if (Option.isNone(discoveryExit.value)) {
        discoveryWarning = `Grok Build model discovery timed out after ${CURSOR_ACP_MODEL_DISCOVERY_TIMEOUT_MS}ms.`;
      } else if (discoveryExit.value.value.length === 0) {
        discoveryWarning = "Grok Build model discovery returned no built-in models.";
      } else {
        discoveredModels = discoveryExit.value;
      }
    }

    const warning = cursorHostWarning(host, cursorSettings, discoveryWarning);
    return {
      ...buildCursorProviderSnapshot({
        checkedAt,
        cursorSettings,
        parsed,
        discoveredModels: Option.getOrElse(
          Option.filter(discoveredModels, (models) => models.length > 0),
          () => [] as const,
        ),
        ...(warning ? { discoveryWarning: warning } : {}),
      }),
      modeGroups: discoveredModeGroups(PROVIDER, listings),
    };
  },
);

export const CursorProviderLive = Layer.effect(
  CursorProvider,
  Effect.gen(function* () {
    const serverSettings = yield* ServerSettingsService;
    const serverConfig = yield* ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const decorateSnapshot = makeProviderEffortCacheDecorator<CursorSettings>({
      provider: PROVIDER,
      stateDir: serverConfig.stateDir,
      workspaceFingerprint: serverConfig.cwd,
      fileSystem,
      path,
      executionIdentity: (settings) => settings.binaryPath,
      configFingerprint: (settings) =>
        JSON.stringify({ apiEndpoint: settings.apiEndpoint, customModels: settings.customModels }),
    });

    const checkProvider = checkCursorProviderStatus().pipe(
      Effect.provideService(ServerSettingsService, serverSettings),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.flatMap((snapshot) =>
        serverSettings.getSettings.pipe(
          Effect.orDie,
          Effect.flatMap((settings) =>
            withCursorHostUsageLimits(snapshot, settings.providers.cursor, spawner),
          ),
        ),
      ),
    );

    return yield* makeManagedServerProvider<CursorSettings>({
      getSettings: serverSettings.getSettings.pipe(
        Effect.map((settings) => settings.providers.cursor),
        Effect.orDie,
      ),
      streamSettings: serverSettings.streamChanges.pipe(
        Stream.map((settings) => settings.providers.cursor),
      ),
      haveSettingsChanged: (previous, next) => !Equal.equals(previous, next),
      initialSnapshot: buildInitialCursorProviderSnapshot,
      checkProvider,
      readUsageLimits: (settings) => readCursorHostUsageLimits(settings, spawner),
      recoverModelDiscovery: true,
      decorateSnapshot,
      enrichSnapshot: ({ settings, snapshot, generation, publishSnapshot }) => {
        if (
          !settings.enabled ||
          snapshot.auth.status === "unauthenticated" ||
          !snapshot.models.some((model) => !model.isCustom && !hasCursorModelCapabilities(model))
        ) {
          return Effect.void;
        }

        const host = detectCursorHostFromVersion(snapshot.version) ?? DEFAULT_CURSOR_HOST;
        return discoverCursorModelCapabilitiesViaAcp(settings, host, snapshot.models).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.flatMap((discoveredModels) => {
            if (discoveredModels.length === 0) return Effect.void;
            const enrichedSnapshot = {
              ...snapshot,
              models: providerModelsFromSettings(
                discoveredModels,
                PROVIDER,
                settings.customModels,
                EMPTY_CAPABILITIES,
              ),
            };
            return decorateSnapshot({ settings, snapshot: enrichedSnapshot, generation }).pipe(
              Effect.flatMap(publishSnapshot),
            );
          }),
          Effect.catchCause((cause) =>
            Effect.logWarning("Cursor ACP background capability enrichment failed", {
              models: snapshot.models.map((model) => model.slug),
              cause: Cause.pretty(cause),
            }).pipe(Effect.asVoid),
          ),
        );
      },
      refreshInterval: CURSOR_REFRESH_INTERVAL,
    });
  }),
);

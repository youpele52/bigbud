import type {
  ClaudeSettings,
  ServerProvider,
  ServerProviderModel,
  ServerProviderSlashCommand,
} from "@bigbud/contracts";
import type { ServerProviderUsageLimits } from "@bigbud/contracts/server/usageLimits.ts";
import { Effect, Equal, FileSystem, Layer, Option, Path, Result, Stream } from "effect";
import { ChildProcessSpawner } from "effect/process";

import {
  buildServerProvider,
  AUTH_PROBE_TIMEOUT_MS,
  DEFAULT_TIMEOUT_MS,
  detailFromResult,
  isCommandMissingCause,
  parseGenericCliVersion,
  providerModelsFromSettings,
  spawnAndCollect,
} from "../../providerSnapshot";
import { makeManagedServerProvider } from "../../makeManagedServerProvider";
import { makeProviderEffortCacheDecorator } from "../../providerEffortCache.ts";
import { ClaudeProvider } from "../../Services/Claude/Provider";
import { ServerSettingsService } from "../../../ws/serverSettings";
import { ServerConfig } from "../../../startup/config.ts";
import { ServerSettingsError } from "@bigbud/contracts";
import {
  BUILT_IN_MODELS,
  DEFAULT_CLAUDE_MODEL_CAPABILITIES,
  dedupeSlashCommands,
  dedupeClaudeModels,
  getClaudeModelCapabilities,
  probeClaudeCapabilities,
} from "./Provider.capabilities";
import {
  claudeAuthMetadata,
  extractClaudeAuthMethodFromOutput,
  extractSubscriptionTypeFromOutput,
  parseClaudeAuthStatusFromOutput,
} from "./ProviderAuth";
import { makeClaudeInitialSnapshot } from "./Provider.initialSnapshot";
import { makeClaudeUsageLimitsUnavailable } from "./Provider.usageLimits";
import { CLAUDE_AGENT_SDK_VERSION } from "./Adapter.sdk.ts";
import { readClaudeSubscriptionUsage } from "./Provider.usageLimits.read.ts";
import { makeShellSafeCommand } from "@bigbud/shared/windowsShellCommand";

const PROVIDER = "claudeAgent" as const;
export { getClaudeModelCapabilities } from "./Provider.capabilities";

// Re-export for external consumers that imported these from this module.
export { parseClaudeAuthStatusFromOutput } from "./ProviderAuth";

const runClaudeCommand = Effect.fn("runClaudeCommand")(function* (args: ReadonlyArray<string>) {
  const claudeSettings = yield* Effect.service(ServerSettingsService).pipe(
    Effect.flatMap((service) => service.getSettings),
    Effect.map((settings) => settings.providers.claudeAgent),
  );
  const command = makeShellSafeCommand(claudeSettings.binaryPath, [...args], {});
  return yield* spawnAndCollect(claudeSettings.binaryPath, command);
});

type ClaudeCapabilitySnapshot = Readonly<{
  subscriptionType: string | undefined;
  slashCommands: ReadonlyArray<ServerProviderSlashCommand>;
  models: ReadonlyArray<ServerProviderModel>;
  modelDiscovery?: import("@bigbud/contracts").ServerProviderModelDiscovery;
  usageLimits: ServerProviderUsageLimits;
}>;

function isClaudeCapabilitySnapshot(value: unknown): value is ClaudeCapabilitySnapshot {
  return !!value && typeof value === "object" && "slashCommands" in value && "models" in value;
}

export const checkClaudeProviderStatus = Effect.fn("checkClaudeProviderStatus")(function* (
  resolveCapabilitiesOrSubscriptionType?: (
    binaryPath: string,
  ) => Effect.Effect<ClaudeCapabilitySnapshot | string | undefined>,
  resolveSlashCommands?: (
    binaryPath: string,
  ) => Effect.Effect<ReadonlyArray<ServerProviderSlashCommand> | undefined>,
): Effect.fn.Return<
  ServerProvider,
  ServerSettingsError,
  ChildProcessSpawner.ChildProcessSpawner | ServerSettingsService
> {
  const claudeSettings = yield* Effect.service(ServerSettingsService).pipe(
    Effect.flatMap((service) => service.getSettings),
    Effect.map((settings) => settings.providers.claudeAgent),
  );
  const checkedAt = new Date().toISOString();
  const unavailableUsageLimits = makeClaudeUsageLimitsUnavailable(checkedAt);
  const fallbackModels = dedupeClaudeModels(
    providerModelsFromSettings(
      BUILT_IN_MODELS,
      PROVIDER,
      claudeSettings.customModels,
      DEFAULT_CLAUDE_MODEL_CAPABILITIES,
    ),
  );

  if (!claudeSettings.enabled) {
    return buildServerProvider({
      provider: PROVIDER,
      enabled: false,
      checkedAt,
      models: fallbackModels,
      modelDiscovery: {
        status: "unavailable",
        source: "fallback",
        version: CLAUDE_AGENT_SDK_VERSION,
        durationMs: 0,
      },
      usageLimits: unavailableUsageLimits,
      probe: {
        installed: false,
        version: null,
        status: "warning",
        auth: { status: "unknown" },
        message: "Claude is disabled in bigbud settings.",
      },
    });
  }

  const versionProbe = yield* runClaudeCommand(["--version"]).pipe(
    Effect.timeoutOption(DEFAULT_TIMEOUT_MS),
    Effect.result,
  );

  if (Result.isFailure(versionProbe)) {
    const error = versionProbe.failure;
    return buildServerProvider({
      provider: PROVIDER,
      enabled: claudeSettings.enabled,
      checkedAt,
      models: fallbackModels,
      modelDiscovery: {
        status: "unavailable",
        source: "fallback",
        version: CLAUDE_AGENT_SDK_VERSION,
        durationMs: 0,
      },
      usageLimits: unavailableUsageLimits,
      probe: {
        installed: !isCommandMissingCause(error),
        version: null,
        status: "error",
        auth: { status: "unknown" },
        message: isCommandMissingCause(error)
          ? "Claude Agent CLI (`claude`) is not installed or not on PATH."
          : `Failed to execute Claude Agent CLI health check: ${error instanceof Error ? error.message : String(error)}.`,
      },
    });
  }

  if (Option.isNone(versionProbe.success)) {
    return buildServerProvider({
      provider: PROVIDER,
      enabled: claudeSettings.enabled,
      checkedAt,
      models: fallbackModels,
      modelDiscovery: {
        status: "unavailable",
        source: "fallback",
        version: CLAUDE_AGENT_SDK_VERSION,
        durationMs: 0,
      },
      usageLimits: unavailableUsageLimits,
      probe: {
        installed: true,
        version: null,
        status: "error",
        auth: { status: "unknown" },
        message:
          "Claude Agent CLI is installed but failed to run. Timed out while running command.",
      },
    });
  }

  const version = versionProbe.success.value;
  const parsedVersion = parseGenericCliVersion(`${version.stdout}\n${version.stderr}`);
  if (version.code !== 0) {
    const detail = detailFromResult(version);
    return buildServerProvider({
      provider: PROVIDER,
      enabled: claudeSettings.enabled,
      checkedAt,
      models: fallbackModels,
      modelDiscovery: {
        status: "unavailable",
        source: "fallback",
        version: CLAUDE_AGENT_SDK_VERSION,
        durationMs: 0,
      },
      usageLimits: unavailableUsageLimits,
      probe: {
        installed: true,
        version: parsedVersion,
        status: "error",
        auth: { status: "unknown" },
        message: detail
          ? `Claude Agent CLI is installed but failed to run. ${detail}`
          : "Claude Agent CLI is installed but failed to run.",
      },
    });
  }

  const runtimeCapabilityResult = resolveCapabilitiesOrSubscriptionType
    ? yield* resolveCapabilitiesOrSubscriptionType(claudeSettings.binaryPath).pipe(
        Effect.orElseSucceed(() => undefined),
      )
    : undefined;
  const runtimeCapabilities = isClaudeCapabilitySnapshot(runtimeCapabilityResult)
    ? runtimeCapabilityResult
    : undefined;
  const slashCommands =
    runtimeCapabilities?.slashCommands ??
    (resolveSlashCommands
      ? yield* resolveSlashCommands(claudeSettings.binaryPath).pipe(
          Effect.orElseSucceed(() => undefined),
        )
      : undefined) ??
    [];
  const dedupedSlashCommands = dedupeSlashCommands(slashCommands);
  const resolvedModels =
    runtimeCapabilities?.models !== undefined &&
    (runtimeCapabilities.models.length > 0 ||
      runtimeCapabilities.modelDiscovery?.status === "empty")
      ? dedupeClaudeModels([
          ...runtimeCapabilities.models,
          ...providerModelsFromSettings(
            [],
            PROVIDER,
            claudeSettings.customModels,
            DEFAULT_CLAUDE_MODEL_CAPABILITIES,
          ),
        ])
      : fallbackModels;

  // ── Auth check + subscription detection ────────────────────────────

  const authProbe = yield* runClaudeCommand(["auth", "status"]).pipe(
    Effect.timeoutOption(AUTH_PROBE_TIMEOUT_MS),
    Effect.result,
  );

  let subscriptionType: string | undefined;
  let authMethod: string | undefined;

  subscriptionType =
    runtimeCapabilities?.subscriptionType ??
    (typeof runtimeCapabilityResult === "string" ? runtimeCapabilityResult : undefined);

  if (!subscriptionType && Result.isSuccess(authProbe) && Option.isSome(authProbe.success)) {
    subscriptionType = extractSubscriptionTypeFromOutput(authProbe.success.value);
    authMethod = extractClaudeAuthMethodFromOutput(authProbe.success.value);
  } else if (Result.isSuccess(authProbe) && Option.isSome(authProbe.success)) {
    authMethod = extractClaudeAuthMethodFromOutput(authProbe.success.value);
  }

  if (Result.isFailure(authProbe)) {
    const error = authProbe.failure;
    return buildServerProvider({
      provider: PROVIDER,
      enabled: claudeSettings.enabled,
      checkedAt,
      models: resolvedModels,
      modelDiscovery: runtimeCapabilities?.modelDiscovery ?? {
        status: "unavailable",
        source: "fallback",
        version: CLAUDE_AGENT_SDK_VERSION,
        durationMs: 0,
      },
      usageLimits: runtimeCapabilities?.usageLimits ?? unavailableUsageLimits,
      slashCommands: dedupedSlashCommands,
      probe: {
        installed: true,
        version: parsedVersion,
        status: "warning",
        auth: { status: "unknown" },
        message:
          error instanceof Error
            ? `Could not verify Claude authentication status: ${error.message}.`
            : "Could not verify Claude authentication status.",
      },
    });
  }

  if (Option.isNone(authProbe.success)) {
    return buildServerProvider({
      provider: PROVIDER,
      enabled: claudeSettings.enabled,
      checkedAt,
      models: resolvedModels,
      modelDiscovery: runtimeCapabilities?.modelDiscovery ?? {
        status: "unavailable",
        source: "fallback",
        version: CLAUDE_AGENT_SDK_VERSION,
        durationMs: 0,
      },
      usageLimits: runtimeCapabilities?.usageLimits ?? unavailableUsageLimits,
      slashCommands: dedupedSlashCommands,
      probe: {
        installed: true,
        version: parsedVersion,
        status: "warning",
        auth: { status: "unknown" },
        message: "Could not verify Claude authentication status. Timed out while running command.",
      },
    });
  }

  const parsed = parseClaudeAuthStatusFromOutput(authProbe.success.value);
  const authMetadata = claudeAuthMetadata({ subscriptionType, authMethod });
  return buildServerProvider({
    provider: PROVIDER,
    enabled: claudeSettings.enabled,
    checkedAt,
    models: resolvedModels,
    modelDiscovery: runtimeCapabilities?.modelDiscovery ?? {
      status: "unavailable",
      source: "fallback",
      version: CLAUDE_AGENT_SDK_VERSION,
      durationMs: 0,
    },
    usageLimits: runtimeCapabilities?.usageLimits ?? unavailableUsageLimits,
    slashCommands: dedupedSlashCommands,
    probe: {
      installed: true,
      version: parsedVersion,
      status: parsed.status,
      auth: {
        ...parsed.auth,
        ...(authMetadata ? authMetadata : {}),
      },
      ...(parsed.message ? { message: parsed.message } : {}),
    },
  });
});

export const ClaudeProviderLive = Layer.effect(
  ClaudeProvider,
  Effect.gen(function* () {
    const serverSettings = yield* ServerSettingsService;
    const serverConfig = yield* ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const decorateSnapshot = makeProviderEffortCacheDecorator<ClaudeSettings>({
      provider: PROVIDER,
      stateDir: serverConfig.stateDir,
      workspaceFingerprint: serverConfig.cwd,
      fileSystem,
      path,
      executionIdentity: (settings) => settings.binaryPath,
      configFingerprint: (settings) => JSON.stringify(settings),
    });
    const checkProvider = checkClaudeProviderStatus((binaryPath) =>
      probeClaudeCapabilities(binaryPath).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Claude model discovery failed", { cause }).pipe(Effect.as(undefined)),
        ),
      ),
    ).pipe(
      Effect.provideService(ServerSettingsService, serverSettings),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );

    return yield* makeManagedServerProvider<ClaudeSettings>({
      getSettings: serverSettings.getSettings.pipe(
        Effect.map((settings) => settings.providers.claudeAgent),
        Effect.orDie,
      ),
      streamSettings: serverSettings.streamChanges.pipe(
        Stream.map((settings) => settings.providers.claudeAgent),
      ),
      haveSettingsChanged: (previous, next) => !Equal.equals(previous, next),
      checkProvider,
      readUsageLimits: (settings) => readClaudeSubscriptionUsage(settings.binaryPath),
      recoverModelDiscovery: true,
      decorateSnapshot,
      initialSnapshot: makeClaudeInitialSnapshot,
    });
  }),
);

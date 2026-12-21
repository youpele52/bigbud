import { discoveredModeGroups } from "../../providerModeDiscovery.ts";
import type { CodexSettings, ServerProviderSkill } from "@bigbud/contracts";
import { Effect, Equal, FileSystem, Layer, Option, Path, Result, Stream } from "effect";
import { ChildProcessSpawner } from "effect/process";

import {
  buildServerProvider,
  DEFAULT_TIMEOUT_MS,
  detailFromResult,
  isCommandMissingCause,
  parseGenericCliVersion,
  spawnAndCollect,
} from "../../providerSnapshot";
import { makeManagedServerProvider } from "../../makeManagedServerProvider";
import { makeProviderEffortCacheDecorator } from "../../providerEffortCache.ts";
import {
  formatCodexCliUpgradeMessage,
  isCodexCliVersionSupported,
  parseCodexCliVersion,
} from "../../codexCliVersion";
import {
  adjustCodexModelsForAccount,
  codexAuthSubLabel,
  codexAuthSubType,
  type CodexAccountSnapshot,
} from "../../codexAccount";
import { probeCodexDiscovery, type CodexDiscoverySnapshot } from "../../codexAppServer";
import { includeConfiguredCodexModels } from "../../codexAppServer.models";
import { CodexProvider } from "../../Services/Codex/Provider";
import { ServerSettingsService } from "../../../ws/serverSettings";
import { ServerConfig } from "../../../startup/config.ts";
import { ServerSettingsError } from "@bigbud/contracts";
import { getCodexFallbackModels } from "./Provider.models";
import { hasCustomModelProvider, parseAuthStatusFromOutput } from "./Provider.auth";
import { makeCodexInitialSnapshot } from "./Provider.initialSnapshot";
import { readCodexSubscriptionUsage } from "./Provider.usageLimits.read.ts";

export { getCodexModelCapabilities } from "./Provider.models";
export {
  parseAuthStatusFromOutput,
  readCodexConfigModelProvider,
  hasCustomModelProvider,
} from "./Provider.auth";
import { makeShellSafeCommand } from "@bigbud/shared/windowsShellCommand";

const PROVIDER = "codex" as const;

const CAPABILITIES_PROBE_TIMEOUT_MS = 8_000;

const probeCodexCapabilities = (input: {
  readonly binaryPath: string;
  readonly homePath?: string;
  readonly cwd: string;
}) =>
  Effect.tryPromise((signal) =>
    probeCodexDiscovery({ ...input, signal, includeUsageLimits: true }),
  ).pipe(
    Effect.timeoutOption(CAPABILITIES_PROBE_TIMEOUT_MS),
    Effect.tap((result) =>
      Option.isNone(result)
        ? Effect.logWarning("Codex model discovery timed out", {
            timeoutMs: CAPABILITIES_PROBE_TIMEOUT_MS,
          })
        : Effect.void,
    ),
    Effect.map(Option.getOrUndefined),
    Effect.catchCause((cause) =>
      Effect.logWarning("Codex model discovery failed", { cause }).pipe(Effect.as(undefined)),
    ),
  );

const runCodexCommand = Effect.fn("runCodexCommand")(function* (args: ReadonlyArray<string>) {
  const settingsService = yield* ServerSettingsService;
  const codexSettings = yield* settingsService.getSettings.pipe(
    Effect.map((settings) => settings.providers.codex),
  );
  const command = makeShellSafeCommand(codexSettings.binaryPath, [...args], {
    env: {
      ...process.env,
      ...(codexSettings.homePath ? { CODEX_HOME: codexSettings.homePath } : {}),
    },
  });
  return yield* spawnAndCollect(codexSettings.binaryPath, command);
});

function isCodexDiscoverySnapshot(
  value: CodexDiscoverySnapshot | CodexAccountSnapshot | undefined,
): value is CodexDiscoverySnapshot {
  return !!value && typeof value === "object" && "account" in value && "skills" in value;
}

export const checkCodexProviderStatus = Effect.fn("checkCodexProviderStatus")(function* (
  resolveDiscoveryOrAccount?: (input: {
    readonly binaryPath: string;
    readonly homePath?: string;
    readonly cwd: string;
  }) => Effect.Effect<CodexDiscoverySnapshot | CodexAccountSnapshot | undefined>,
  resolveSkills?: (input: {
    readonly binaryPath: string;
    readonly homePath?: string;
    readonly cwd: string;
  }) => Effect.Effect<ReadonlyArray<ServerProviderSkill> | undefined>,
): Effect.fn.Return<
  import("@bigbud/contracts").ServerProvider,
  ServerSettingsError,
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path
  | ServerSettingsService
> {
  const codexSettings = yield* Effect.service(ServerSettingsService).pipe(
    Effect.flatMap((service) => service.getSettings),
    Effect.map((settings) => settings.providers.codex),
  );
  const checkedAt = new Date().toISOString();
  const fallbackModels = getCodexFallbackModels(codexSettings.customModels);

  if (!codexSettings.enabled) {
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
        message: "Codex is disabled in bigbud settings.",
      },
    });
  }

  const versionProbe = yield* runCodexCommand(["--version"]).pipe(
    Effect.timeoutOption(DEFAULT_TIMEOUT_MS),
    Effect.result,
  );

  if (Result.isFailure(versionProbe)) {
    const error = versionProbe.failure;
    return buildServerProvider({
      provider: PROVIDER,
      enabled: codexSettings.enabled,
      checkedAt,
      models: fallbackModels,
      probe: {
        installed: !isCommandMissingCause(error),
        version: null,
        status: "error",
        auth: { status: "unknown" },
        message: isCommandMissingCause(error)
          ? "Codex CLI (`codex`) is not installed or not on PATH."
          : `Failed to execute Codex CLI health check: ${error instanceof Error ? error.message : String(error)}.`,
      },
    });
  }

  if (Option.isNone(versionProbe.success)) {
    return buildServerProvider({
      provider: PROVIDER,
      enabled: codexSettings.enabled,
      checkedAt,
      models: fallbackModels,
      probe: {
        installed: true,
        version: null,
        status: "error",
        auth: { status: "unknown" },
        message: "Codex CLI is installed but failed to run. Timed out while running command.",
      },
    });
  }

  const version = versionProbe.success.value;
  const parsedVersion =
    parseCodexCliVersion(`${version.stdout}\n${version.stderr}`) ??
    parseGenericCliVersion(`${version.stdout}\n${version.stderr}`);
  if (version.code !== 0) {
    const detail = detailFromResult(version);
    return buildServerProvider({
      provider: PROVIDER,
      enabled: codexSettings.enabled,
      checkedAt,
      models: fallbackModels,
      probe: {
        installed: true,
        version: parsedVersion,
        status: "error",
        auth: { status: "unknown" },
        message: detail
          ? `Codex CLI is installed but failed to run. ${detail}`
          : "Codex CLI is installed but failed to run.",
      },
    });
  }

  if (parsedVersion && !isCodexCliVersionSupported(parsedVersion)) {
    return buildServerProvider({
      provider: PROVIDER,
      enabled: codexSettings.enabled,
      checkedAt,
      models: fallbackModels,
      probe: {
        installed: true,
        version: parsedVersion,
        status: "error",
        auth: { status: "unknown" },
        message: formatCodexCliUpgradeMessage(parsedVersion),
      },
    });
  }

  const discoveryOrAccount = resolveDiscoveryOrAccount
    ? yield* resolveDiscoveryOrAccount({
        binaryPath: codexSettings.binaryPath,
        homePath: codexSettings.homePath,
        cwd: process.cwd(),
      }).pipe(Effect.orElseSucceed(() => undefined))
    : undefined;
  const discovery = isCodexDiscoverySnapshot(discoveryOrAccount) ? discoveryOrAccount : undefined;
  const account =
    discovery?.account ??
    (discoveryOrAccount && !isCodexDiscoverySnapshot(discoveryOrAccount)
      ? discoveryOrAccount
      : undefined);
  const skills =
    discovery?.skills ??
    (resolveSkills
      ? yield* resolveSkills({
          binaryPath: codexSettings.binaryPath,
          homePath: codexSettings.homePath,
          cwd: process.cwd(),
        }).pipe(Effect.orElseSucceed(() => undefined))
      : undefined) ??
    [];
  const resolvedModels = discovery
    ? includeConfiguredCodexModels(discovery.models, codexSettings.customModels)
    : adjustCodexModelsForAccount(fallbackModels, account);
  const modelDiscovery = {
    status: discovery ? (discovery.models.length ? "live" : "empty") : "unavailable",
    source: discovery ? "codex-app-server" : "fallback",
    durationMs: 0,
  } as const;

  if (yield* hasCustomModelProvider) {
    return buildServerProvider({
      provider: PROVIDER,
      enabled: codexSettings.enabled,
      checkedAt,
      models: resolvedModels,
      modeGroups: discoveredModeGroups(PROVIDER, discovery?.modeListings),
      modelDiscovery,
      skills,
      probe: {
        installed: true,
        version: parsedVersion,
        status: "ready",
        auth: { status: "unknown" },
        message: "Using a custom Codex model provider; OpenAI login check skipped.",
      },
    });
  }

  const authProbe = yield* runCodexCommand(["login", "status"]).pipe(
    Effect.timeoutOption(DEFAULT_TIMEOUT_MS),
    Effect.result,
  );

  if (Result.isFailure(authProbe)) {
    const error = authProbe.failure;
    return buildServerProvider({
      provider: PROVIDER,
      enabled: codexSettings.enabled,
      checkedAt,
      models: resolvedModels,
      modeGroups: discoveredModeGroups(PROVIDER, discovery?.modeListings),
      modelDiscovery,
      skills,
      probe: {
        installed: true,
        version: parsedVersion,
        status: "warning",
        auth: { status: "unknown" },
        message:
          error instanceof Error
            ? `Could not verify Codex authentication status: ${error.message}.`
            : "Could not verify Codex authentication status.",
      },
    });
  }

  if (Option.isNone(authProbe.success)) {
    return buildServerProvider({
      provider: PROVIDER,
      enabled: codexSettings.enabled,
      checkedAt,
      models: resolvedModels,
      modeGroups: discoveredModeGroups(PROVIDER, discovery?.modeListings),
      modelDiscovery,
      skills,
      probe: {
        installed: true,
        version: parsedVersion,
        status: "warning",
        auth: { status: "unknown" },
        message: "Could not verify Codex authentication status. Timed out while running command.",
      },
    });
  }

  const parsed = parseAuthStatusFromOutput(authProbe.success.value);
  const authType = codexAuthSubType(account);
  const authLabel = codexAuthSubLabel(account);
  return buildServerProvider({
    provider: PROVIDER,
    enabled: codexSettings.enabled,
    checkedAt,
    models: resolvedModels,
    modeGroups: discoveredModeGroups(PROVIDER, discovery?.modeListings),
    modelDiscovery,
    skills,
    ...(parsed.auth.status === "authenticated" && discovery?.usageLimits
      ? { usageLimits: discovery.usageLimits }
      : {}),
    probe: {
      installed: true,
      version: parsedVersion,
      status: parsed.status,
      auth: {
        ...parsed.auth,
        ...(authType ? { type: authType } : {}),
        ...(authLabel ? { label: authLabel } : {}),
      },
      ...(parsed.message ? { message: parsed.message } : {}),
    },
  });
});

export const CodexProviderLive = Layer.effect(
  CodexProvider,
  Effect.gen(function* () {
    const serverSettings = yield* ServerSettingsService;
    const serverConfig = yield* ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const decorateSnapshot = makeProviderEffortCacheDecorator<CodexSettings>({
      provider: PROVIDER,
      stateDir: serverConfig.stateDir,
      workspaceFingerprint: serverConfig.cwd,
      fileSystem,
      path,
      executionIdentity: (settings) => settings.binaryPath,
      configFingerprint: (settings) =>
        JSON.stringify({ homePath: settings.homePath, customModels: settings.customModels }),
    });
    const checkProvider = checkCodexProviderStatus(probeCodexCapabilities).pipe(
      Effect.provideService(ServerSettingsService, serverSettings),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );

    return yield* makeManagedServerProvider<CodexSettings>({
      getSettings: serverSettings.getSettings.pipe(
        Effect.map((settings) => settings.providers.codex),
        Effect.orDie,
      ),
      streamSettings: serverSettings.streamChanges.pipe(
        Stream.map((settings) => settings.providers.codex),
      ),
      haveSettingsChanged: (previous, next) => !Equal.equals(previous, next),
      checkProvider,
      readUsageLimits: readCodexSubscriptionUsage,
      recoverModelDiscovery: true,
      decorateSnapshot,
      initialSnapshot: makeCodexInitialSnapshot,
    });
  }),
);

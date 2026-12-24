import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OH_MY_PI_THINKING_LEVEL_OPTIONS } from "@bigbud/contracts/core/model";
import { formatEffortLabel, withEffortProvenance } from "@bigbud/shared/model";
import type { OhMyPiSettings } from "@bigbud/contracts/settings";
import type { ServerProvider } from "@bigbud/contracts/server/server.providers.ts";
import { Context, Effect, Equal, Layer, Schema, Stream } from "effect";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import type { ServerProviderShape } from "../../Services/ServerProvider.ts";
import { makeManagedServerProvider } from "../../makeManagedServerProvider.ts";
import {
  buildServerProvider,
  isCommandMissingCause,
  type ProviderProbeResult,
} from "../../providerSnapshot.ts";
import {
  EMPTY_MODEL_CAPABILITIES,
  buildPiFamilyModels,
  mapPiSlashCommands,
} from "../Pi/Provider.utils.ts";
import { ohMyPiVersionAdvisory, requireSupportedOhMyPiVersion } from "./Provider.version.ts";
import { getOhMyPiVersion } from "./Cli.ts";
import { spawnOhMyPi } from "./RpcProcess.ts";

export class OhMyPiProvider extends Context.Service<OhMyPiProvider, ServerProviderShape>()(
  "@bigbud/server/provider/Layers/OhMyPi/Provider/OhMyPiProvider",
) {}

const identity = Schema.String.pipe(Schema.check(Schema.isNonEmpty()));
const catalog = Schema.Struct({
  models: Schema.Array(
    Schema.Struct({
      provider: identity,
      id: identity,
      name: Schema.optionalKey(Schema.String),
      reasoning: Schema.optionalKey(Schema.Boolean),
      thinking: Schema.optionalKey(
        Schema.Struct({
          efforts: Schema.optionalKey(Schema.Array(Schema.String)),
          requiresEffort: Schema.optionalKey(Schema.Boolean),
          suppressWhenOff: Schema.optionalKey(Schema.Boolean),
          defaultLevel: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  ),
});
const commands = Schema.Struct({
  commands: Schema.Array(
    Schema.Struct({ name: identity, description: Schema.optionalKey(Schema.String) }),
  ),
});
// Only expose actions which cannot transfer the session or start autonomous work.
const supportedCommands = new Set([
  "mcp",
  "compact",
  "plan",
  "context",
  "usage",
  "session",
  "help",
  "todo",
]);

export function decodeOhMyPiDiscovery(modelData: unknown, commandData: unknown) {
  const models = Schema.decodeUnknownSync(catalog)(modelData).models.map((model) => ({
    id: model.id,
    provider: model.provider,
    capabilities: nativeCapabilities(model),
    name: model.name ?? model.id,
  }));
  const listed = Schema.decodeUnknownSync(commands)(commandData).commands;
  const slashCommands = mapPiSlashCommands(
    listed
      .filter(({ name }) => supportedCommands.has(name))
      .map((entry) =>
        entry.name === "mcp"
          ? {
              name: "mcp",
              description:
                "List MCP servers, or enable/disable a named server after confirmation. Restart the session to apply changes.",
            }
          : entry,
      ),
  );
  return { models, slashCommands };
}

function nativeCapabilities({ reasoning, thinking }: (typeof catalog.Type)["models"][number]) {
  if (reasoning !== false && !thinking?.efforts) return EMPTY_MODEL_CAPABILITIES;
  const levels =
    reasoning === false
      ? []
      : OH_MY_PI_THINKING_LEVEL_OPTIONS.filter((value) =>
          value === "off"
            ? !thinking?.requiresEffort || thinking.suppressWhenOff
            : thinking?.efforts?.includes(value),
        );
  return withEffortProvenance(
    {
      ...EMPTY_MODEL_CAPABILITIES,
      reasoningEffortLevels: levels.map((value) => ({
        value,
        label: formatEffortLabel(value),
        ...(thinking?.defaultLevel === value ? { isDefault: true } : {}),
      })),
    },
    levels.length ? "verified-supported" : "verified-unsupported",
    "live",
  );
}

async function probe(binaryPath: string, signal: AbortSignal) {
  const cwd = await mkdtemp(join(tmpdir(), "bigbud-omp-probe-"));
  try {
    signal.throwIfAborted();
    const rpc = await spawnOhMyPi({
      binaryPath,
      signal,
      cwd,
      args: ["--mode", "rpc", "--no-ui", "--no-session", "--no-tools", "--no-extensions"],
      onFrame: () => {},
      onExit: () => {},
    });
    try {
      signal.throwIfAborted();
      await rpc.request({ type: "get_state" });
      const models = await rpc.request({ type: "get_available_models" });
      const commandData = await rpc.request({ type: "get_available_commands" });
      return decodeOhMyPiDiscovery(models, commandData);
    } finally {
      await rpc.close();
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

function snapshot(
  settings: OhMyPiSettings,
  result: ProviderProbeResult,
  discovery?: ReturnType<typeof decodeOhMyPiDiscovery>,
  durationMs = 0,
): ServerProvider {
  return buildServerProvider({
    provider: "ohMyPi",
    enabled: settings.enabled,
    checkedAt: new Date().toISOString(),
    probe: result,
    models: buildPiFamilyModels(
      "ohMyPi",
      discovery?.models ?? [],
      settings.customModels,
      (model) => model.capabilities,
    ),
    slashCommands: discovery?.slashCommands ?? [],
    modelDiscovery: {
      source: "omp-rpc",
      durationMs,
      status: discovery ? (discovery.models.length ? "live" : "empty") : "unavailable",
    },
  });
}

function initialSnapshot(settings: OhMyPiSettings) {
  return snapshot(settings, {
    installed: false,
    version: null,
    status: "warning",
    auth: { status: "unknown" },
    message: settings.enabled
      ? "Checking oh-my-pi availability…"
      : "oh-my-pi is disabled in Settings.",
  });
}

export async function checkOhMyPi(
  settings: OhMyPiSettings,
  signal: AbortSignal,
  dependencies = { version: getOhMyPiVersion, probe },
) {
  if (!settings.enabled) return initialSnapshot(settings);
  const started = Date.now();
  let version: string | null = null;
  try {
    version = await dependencies.version(settings.binaryPath);
    try {
      requireSupportedOhMyPiVersion(version);
    } catch (cause) {
      return snapshot(settings, {
        installed: true,
        version,
        status: "error",
        auth: { status: "unknown" },
        message: cause instanceof Error ? cause.message : "Unsupported oh-my-pi version.",
      });
    }
    const discovery = await dependencies.probe(settings.binaryPath, signal);
    const advisory = ohMyPiVersionAdvisory(version);
    const message =
      discovery.models.length > 0
        ? advisory
        : "No models available. Configure a model or sign in with omp and refresh.";
    return snapshot(
      settings,
      {
        installed: true,
        version,
        status: message ? "warning" : "ready",
        auth: { status: "unknown" },
        ...(message ? { message } : {}),
      },
      discovery,
      Date.now() - started,
    );
  } catch (error) {
    const missing = version === null && isCommandMissingCause(error);
    // Never return stderr, provider response bodies or credentials in a snapshot.
    const timedOut = error instanceof Error && /timeout|timed out/i.test(error.message);
    return snapshot(
      settings,
      {
        installed: !missing,
        version,
        status: "error",
        auth: { status: "unknown" },
        message: missing
          ? "oh-my-pi (omp) was not found. Check the executable path in Settings."
          : timedOut
            ? "oh-my-pi discovery timed out. Refresh to retry."
            : "Could not verify oh-my-pi RPC support. Check the executable and update omp in Settings.",
      },
      undefined,
      Date.now() - started,
    );
  }
}

export const OhMyPiProviderLive = Layer.effect(
  OhMyPiProvider,
  Effect.gen(function* () {
    const service = yield* ServerSettingsService;
    const getSettings = service.getSettings.pipe(Effect.map((s) => s.providers.ohMyPi));
    return yield* makeManagedServerProvider<OhMyPiSettings>({
      getSettings: getSettings.pipe(Effect.orDie),
      streamSettings: service.streamChanges.pipe(Stream.map((s) => s.providers.ohMyPi)),
      haveSettingsChanged: (a, b) => !Equal.equals(a, b),
      initialSnapshot,
      checkProvider: getSettings.pipe(
        Effect.flatMap((settings) => Effect.promise((signal) => checkOhMyPi(settings, signal))),
      ),
      probeTimeout: "25 seconds",
      recoverModelDiscovery: true,
    });
  }),
);

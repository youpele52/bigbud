import { parseSessionModeState, type AcpSessionModeState } from "../../acp/AcpRuntimeModel.ts";
import * as nodeFs from "node:fs";
import * as nodeOs from "node:os";
import * as nodePath from "node:path";

import type { CursorSettings, ModelCapabilities, ServerProviderModel } from "@bigbud/contracts";
import { Cause } from "effect";
import { Effect, Layer } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { AcpSessionRuntime } from "../../acp/AcpSessionRuntime.ts";
import { buildCursorAcpSpawnInput, cursorAcpHostOptions } from "../../acp/CursorAcpSupport.ts";
import type { CursorHost } from "./Provider.host.ts";
import {
  buildCursorCapabilitiesFromConfigOptions,
  buildCursorDiscoveredModels,
  buildCursorDiscoveredModelsFromConfigOptions,
  findCursorModelConfigOption,
  flattenSessionConfigSelectOptions,
  hasCursorModelCapabilities,
} from "./Provider.config.ts";
import {
  CURSOR_ACP_MODEL_CAPABILITY_TIMEOUT,
  CURSOR_ACP_MODEL_DISCOVERY_CONCURRENCY,
  CURSOR_PARAMETERIZED_MODEL_PICKER_CAPABILITIES,
  EMPTY_CAPABILITIES,
} from "./Provider.shared.ts";

const makeCursorAcpProbeRuntime = (cursorSettings: CursorSettings, host: CursorHost) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const probeCwd = yield* Effect.acquireRelease(
      Effect.sync(() =>
        nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "bigbud-cursor-provider-probe-")),
      ),
      (directory) => Effect.sync(() => nodeFs.rmSync(directory, { recursive: true, force: true })),
    );
    const acpContext = yield* Layer.build(
      AcpSessionRuntime.layer({
        spawn: buildCursorAcpSpawnInput(cursorSettings, probeCwd, host),
        cwd: probeCwd,
        clientInfo: { name: "bigcode-provider-probe", version: "0.0.0" },
        ...cursorAcpHostOptions(host),
        clientCapabilities: CURSOR_PARAMETERIZED_MODEL_PICKER_CAPABILITIES,
      }).pipe(Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner))),
    );
    return yield* Effect.service(AcpSessionRuntime).pipe(Effect.provide(acpContext));
  });

const withCursorAcpProbeRuntime = <A, E, R>(
  cursorSettings: CursorSettings,
  host: CursorHost,
  useRuntime: (acp: AcpSessionRuntime["Service"]) => Effect.Effect<A, E, R>,
) =>
  makeCursorAcpProbeRuntime(cursorSettings, host).pipe(Effect.flatMap(useRuntime), Effect.scoped);

export const discoverCursorModelsViaAcp = (
  cursorSettings: CursorSettings,
  host: CursorHost,
  onModes?: (state: AcpSessionModeState | undefined) => void,
) =>
  withCursorAcpProbeRuntime(cursorSettings, host, (acp) =>
    Effect.map(acp.start(), (started) => {
      onModes?.(parseSessionModeState(started.sessionSetupResult));
      return buildCursorDiscoveredModelsFromConfigOptions(
        started.sessionSetupResult.configOptions ?? [],
      );
    }),
  );

export const discoverCursorModelCapabilitiesViaAcp = (
  cursorSettings: CursorSettings,
  host: CursorHost,
  existingModels: ReadonlyArray<ServerProviderModel>,
) =>
  withCursorAcpProbeRuntime(cursorSettings, host, (acp) =>
    Effect.gen(function* () {
      const started = yield* acp.start();
      const initialConfigOptions = started.sessionSetupResult.configOptions ?? [];
      const modelOption = findCursorModelConfigOption(initialConfigOptions);
      const modelChoices = flattenSessionConfigSelectOptions(modelOption);
      if (!modelOption || modelChoices.length === 0) return [];

      const currentModelValue =
        modelOption.type === "select" ? modelOption.currentValue?.trim() || undefined : undefined;
      const capabilitiesBySlug = new Map<string, ModelCapabilities>();
      if (currentModelValue) {
        capabilitiesBySlug.set(
          currentModelValue,
          buildCursorCapabilitiesFromConfigOptions(initialConfigOptions),
        );
      }

      const liveModelSlugs = new Set(
        existingModels
          .filter((model) => !model.isCustom && hasCursorModelCapabilities(model))
          .map((model) => model.slug),
      );
      const targetModelSlugs = new Set(
        modelChoices
          .map((modelChoice) => modelChoice.value.trim())
          .filter((slug) => !liveModelSlugs.has(slug)),
      );
      const probedCapabilities = yield* Effect.forEach(
        modelChoices,
        (modelChoice) => {
          const modelSlug = modelChoice.value.trim();
          if (!modelSlug || !targetModelSlugs.has(modelSlug) || capabilitiesBySlug.has(modelSlug)) {
            return Effect.void.pipe(
              Effect.as<readonly [string, ModelCapabilities] | undefined>(undefined),
            );
          }

          return withCursorAcpProbeRuntime(cursorSettings, host, (probeAcp) =>
            Effect.gen(function* () {
              const probeStarted = yield* probeAcp.start();
              const probeConfigOptions = probeStarted.sessionSetupResult.configOptions ?? [];
              const probeModelOption = findCursorModelConfigOption(probeConfigOptions);
              const probeCurrentModelValue =
                probeModelOption?.type === "select"
                  ? probeModelOption.currentValue?.trim() || undefined
                  : undefined;
              yield* Effect.annotateCurrentSpan({
                "cursor.acp.model.value": modelSlug,
                "cursor.acp.model.currentValue": probeCurrentModelValue,
                "cursor.acp.config_option_id": probeModelOption?.id ?? modelOption.id,
              });
              const nextConfigOptions =
                probeCurrentModelValue === modelSlug
                  ? probeConfigOptions
                  : yield* probeAcp
                      .setConfigOption(probeModelOption?.id ?? modelOption.id, modelSlug)
                      .pipe(Effect.map((response) => response.configOptions ?? []));
              const selected = findCursorModelConfigOption(nextConfigOptions);
              if (selected?.type !== "select" || selected.currentValue?.trim() !== modelSlug) {
                // The agent did not prove the switch. Never attribute the old model's effort to this one.
                return undefined;
              }
              return [
                modelSlug,
                buildCursorCapabilitiesFromConfigOptions(nextConfigOptions),
              ] as const;
            }),
          ).pipe(
            Effect.timeout(CURSOR_ACP_MODEL_CAPABILITY_TIMEOUT),
            Effect.retry({ times: 3 }),
            Effect.withSpan("cursor-acp-model-capability-probe"),
            Effect.catchCause((cause) =>
              Effect.logWarning("Cursor ACP capability probe failed", {
                modelSlug,
                cause: Cause.pretty(cause),
              }),
            ),
          );
        },
        { concurrency: CURSOR_ACP_MODEL_DISCOVERY_CONCURRENCY },
      );

      for (const entry of probedCapabilities) {
        if (entry) capabilitiesBySlug.set(entry[0], entry[1]);
      }

      return buildCursorDiscoveredModels(
        modelChoices.map((modelChoice) => ({
          slug: modelChoice.value.trim(),
          name: modelChoice.name.trim(),
          capabilities: capabilitiesBySlug.get(modelChoice.value.trim()) ?? EMPTY_CAPABILITIES,
        })),
      );
    }).pipe(Effect.withSpan("cursor-acp-model-capability-discovery", {})),
  );

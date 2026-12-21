/**
 * The Antigravity model catalog: models from the session's `model` option, each with only the
 * thinking levels it reported when selected.
 *
 * Adapted from upstream t3code `AntigravityProvider.ts` (`buildAntigravityModelsFromSession`,
 * `mergeLiveThinkingConfig`): option groups are flattened without merging distinct ids,
 * duplicate names are labelled, and live sessions update levels but never a model's default
 * level. bigbud's `ServerProviderModel` has no alias field, so the `default` sentinel is resolved
 * by `AntigravityAcpSupport.model.ts` rather than marked here.
 *
 * @module AntigravityProvider.models
 */
import type { ModelCapabilities, ServerProviderModel } from "@bigbud/contracts";
import type * as EffectAcpSchema from "effect-acp/schema";

import {
  antigravityCurrentModel,
  antigravityListedModels,
  antigravityThinkingConfigOption,
} from "../../acp/AntigravityAcpSupport.model.ts";
import {
  flattenAcpSessionConfigSelectOptions,
  buildAcpEffortLevels,
  type AcpSessionSelectOption,
} from "../../acp/acpSessionEffort.ts";
import { EMPTY_CAPABILITIES } from "./Provider.shared.ts";

type ConfigOptions = ReadonlyArray<EffectAcpSchema.SessionConfigOption>;

export interface AntigravityThinkingLevels {
  readonly option: EffectAcpSchema.SessionConfigOption;
  /** The model's own default level, known only from discovery (a fresh session). */
  readonly defaultValue: string | undefined;
}

function modeListings(options: ConfigOptions) {
  const mode = options.find((option) => option.id === "mode" && option.type === "select");
  return flattenAcpSessionConfigSelectOptions(mode).map(({ value: id, name: label }) => ({
    id,
    label,
  }));
}
export interface AntigravityModelCatalog {
  readonly modes?: ReturnType<typeof modeListings> | undefined;
  readonly models: ReadonlyArray<AcpSessionSelectOption>;
  /** The model a fresh session starts on. */
  readonly defaultModel: string | undefined;
  /** `null` means the model reported no thinking option. */
  readonly thinking: ReadonlyMap<string, AntigravityThinkingLevels | null>;
}

export const EMPTY_ANTIGRAVITY_CATALOG: AntigravityModelCatalog = {
  models: [],
  defaultModel: undefined,
  thinking: new Map(),
};

function thinkingFrom(configOptions: ConfigOptions, authoritative: boolean) {
  const option = antigravityThinkingConfigOption(configOptions);
  if (!option) return null;
  const current = option.type === "select" ? option.currentValue : undefined;
  return { option, defaultValue: authoritative ? current : undefined };
}

/**
 * The catalog from a discovery session: its initial options plus, per model, the options
 * `set_config_option("model", …)` returned. All observations here are authoritative defaults.
 */
export function buildAntigravityCatalog(
  initial: ConfigOptions,
  perModel: ReadonlyMap<string, ConfigOptions> = new Map(),
): AntigravityModelCatalog {
  const thinking = new Map<string, AntigravityThinkingLevels | null>();
  const current = antigravityCurrentModel(initial);
  if (current) thinking.set(current, thinkingFrom(initial, true));
  for (const [model, options] of perModel) {
    if (antigravityCurrentModel(options) === model)
      thinking.set(model, thinkingFrom(options, true));
  }
  return {
    modes: modeListings(initial),
    models: antigravityListedModels(initial),
    defaultModel: current,
    thinking,
  };
}

/**
 * Folds a live session's options into the catalog: newly listed models appear, the selected
 * model's levels are refreshed, and its known default level is kept when still offered.
 */
export function mergeAntigravityLiveConfigOptions(
  catalog: AntigravityModelCatalog,
  configOptions: ConfigOptions,
): AntigravityModelCatalog {
  const listed = antigravityListedModels(configOptions);
  const current = antigravityCurrentModel(configOptions);
  const thinking = new Map(catalog.thinking);
  if (current) {
    const next = thinkingFrom(configOptions, false);
    const previousDefault = catalog.thinking.get(current)?.defaultValue;
    const offered =
      next?.option.type === "select" &&
      next.option.options.some((entry) =>
        "value" in entry
          ? entry.value === previousDefault
          : entry.options.some((nested) => nested.value === previousDefault),
      );
    thinking.set(
      current,
      next === null
        ? null
        : { option: next.option, defaultValue: offered ? previousDefault : undefined },
    );
  }
  const modes = modeListings(configOptions);
  return {
    modes: modes.length ? modes : catalog.modes,
    models: listed.length > 0 ? listed : catalog.models,
    defaultModel: catalog.defaultModel,
    thinking,
  };
}

function capabilitiesFor(levels: AntigravityThinkingLevels | null | undefined): ModelCapabilities {
  if (levels === undefined) return EMPTY_CAPABILITIES;
  const capabilities = buildAcpEffortLevels(
    levels === null ? [] : [levels.option],
    EMPTY_CAPABILITIES,
  );
  if (levels === null) {
    return {
      ...capabilities,
      effortMetadataStatus: "verified-unsupported",
      effortMetadataOrigin: "live",
    };
  }
  return {
    ...capabilities,
    reasoningEffortLevels: capabilities.reasoningEffortLevels.map((level) =>
      level.value === levels.defaultValue
        ? { value: level.value, label: level.label, isDefault: true }
        : level,
    ),
  };
}

export function buildAntigravityServerModels(
  catalog: AntigravityModelCatalog,
): ReadonlyArray<ServerProviderModel> {
  const seen = new Set<string>();
  const names = new Set<string>();
  return catalog.models.flatMap((entry): Array<ServerProviderModel> => {
    if (!entry.value || seen.has(entry.value)) return [];
    seen.add(entry.value);
    const baseName = entry.name || entry.value;
    const name = names.has(baseName) ? `${baseName} (${entry.value})` : baseName;
    names.add(baseName);
    return [
      {
        slug: entry.value,
        name,
        isCustom: false,
        capabilities: capabilitiesFor(catalog.thinking.get(entry.value)),
      },
    ];
  });
}

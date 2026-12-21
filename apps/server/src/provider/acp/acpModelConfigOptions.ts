/**
 * Provider-neutral model discovery from ACP session config options.
 *
 * @module acpModelConfigOptions
 */
import type { ModelCapabilities, ServerProviderModel } from "@bigbud/contracts";
import type * as EffectAcpSchema from "effect-acp/schema";

import { flattenAcpSessionConfigSelectOptions } from "./acpSessionEffort.ts";

export interface AcpDiscoveredModel {
  readonly slug: string;
  readonly name: string;
  readonly capabilities: ModelCapabilities;
}

export function findAcpModelConfigOption(
  configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption>,
): EffectAcpSchema.SessionConfigOption | undefined {
  return configOptions.find((option) => option.category === "model");
}

/** Provider models in discovery order, skipping empty and repeated slugs. */
export function buildAcpDiscoveredModels(
  discoveredModels: ReadonlyArray<AcpDiscoveredModel>,
): ReadonlyArray<ServerProviderModel> {
  const seen = new Set<string>();
  return discoveredModels.flatMap((model) => {
    if (!model.slug || seen.has(model.slug)) {
      return [];
    }
    seen.add(model.slug);
    return [
      {
        slug: model.slug,
        name: model.name,
        isCustom: false,
        capabilities: model.capabilities,
      } satisfies ServerProviderModel,
    ];
  });
}

/**
 * Models listed by the `model` config option. Only the currently selected model's capabilities
 * are known from the options, so it gets `currentCapabilities`; the others get `otherCapabilities`.
 */
export function buildAcpModelsFromConfigOptions(
  configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption> | null | undefined,
  capabilities: {
    readonly current: (
      configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption>,
    ) => ModelCapabilities;
    readonly other: ModelCapabilities;
  },
): ReadonlyArray<ServerProviderModel> {
  if (!configOptions || configOptions.length === 0) {
    return [];
  }

  const modelOption = findAcpModelConfigOption(configOptions);
  const modelChoices = flattenAcpSessionConfigSelectOptions(modelOption);
  if (!modelOption || modelChoices.length === 0) {
    return [];
  }

  const currentModelValue =
    modelOption.type === "select" ? modelOption.currentValue?.trim() || undefined : undefined;
  const currentModelCapabilities = capabilities.current(configOptions);

  return buildAcpDiscoveredModels(
    modelChoices.map((modelChoice) => ({
      slug: modelChoice.value.trim(),
      name: modelChoice.name.trim(),
      capabilities:
        currentModelValue === modelChoice.value.trim()
          ? currentModelCapabilities
          : capabilities.other,
    })),
  );
}

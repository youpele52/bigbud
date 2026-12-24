import { SELECTABLE_PROVIDER_KINDS } from "@bigbud/contracts/constants/provider.constant.ts";
import {
  DEFAULT_MODEL_BY_PROVIDER,
  type ModelSelection,
  type ModelCapabilities,
  type ProviderKind,
  type ServerProvider,
  type ServerProviderModel,
} from "@bigbud/contracts";
import { normalizeModelSlug } from "@bigbud/shared/model";

const EMPTY_CAPABILITIES: ModelCapabilities = {
  reasoningEffortLevels: [],
  supportsFastMode: false,
  supportsThinkingToggle: false,
  contextWindowOptions: [],
  promptInjectedEffortLevels: [],
};

export function getProviderModels(
  providers: ReadonlyArray<ServerProvider>,
  provider: ProviderKind,
): ReadonlyArray<ServerProviderModel> {
  return providers.find((candidate) => candidate.provider === provider)?.models ?? [];
}

export function getProviderSnapshot(
  providers: ReadonlyArray<ServerProvider>,
  provider: ProviderKind,
): ServerProvider | undefined {
  return providers.find((candidate) => candidate.provider === provider);
}

export function isProviderEnabled(
  providers: ReadonlyArray<ServerProvider>,
  provider: ProviderKind,
): boolean {
  const snapshot = getProviderSnapshot(providers, provider);
  return provider !== "opencode" && (snapshot?.enabled ?? provider !== "opencodeV2");
}

export function resolveSelectableProvider(
  providers: ReadonlyArray<ServerProvider>,
  provider: ProviderKind | null | undefined,
): ProviderKind {
  // If user explicitly selected a provider, keep it even if unusable —
  // the UI will display the error/warning state and block selection.
  if (provider && provider !== "opencode") {
    return provider;
  }
  // Only fall back when no provider was explicitly selected.
  const fromSnapshot = providers.find(
    (candidate) =>
      candidate.provider !== "opencodeV2" && candidate.provider !== "opencode" && candidate.enabled,
  )?.provider;
  if (fromSnapshot) return fromSnapshot;
  return SELECTABLE_PROVIDER_KINDS[0]!;
}

/**
 * Keep explicit choices stable in general, but do not strand an unstarted
 * composer on a provider that launch recovery has confirmed is unavailable.
 */
export function resolveStartupSelectableProvider(
  providers: ReadonlyArray<ServerProvider>,
  provider: ProviderKind,
): ProviderKind {
  const selected = getProviderSnapshot(providers, provider);
  if (provider === "opencodeV2") return provider;
  const launchRecovery =
    selected?.initialProbeComplete === false ||
    selected?.recovery?.trigger === "startup" ||
    selected?.recovery?.trigger === "background";
  if (!launchRecovery || selected?.status === "ready") return provider;
  return getFirstReadyProvider(providers)?.provider ?? provider;
}

export function getProviderModelCapabilities(
  models: ReadonlyArray<ServerProviderModel>,
  model: string | null | undefined,
  provider: ProviderKind,
  subProviderID?: string | null | undefined,
): ModelCapabilities {
  const slug = normalizeModelSlug(model, provider);
  const matches = models.filter((candidate) => candidate.slug === slug);
  if (subProviderID) {
    return (
      matches.find((candidate) => candidate.subProviderID === subProviderID)?.capabilities ??
      EMPTY_CAPABILITIES
    );
  }
  if (matches.length !== 1) {
    return EMPTY_CAPABILITIES;
  }
  return matches[0]?.capabilities ?? EMPTY_CAPABILITIES;
}

export function getDefaultServerModel(
  providers: ReadonlyArray<ServerProvider>,
  provider: ProviderKind,
): string {
  const models = getProviderModels(providers, provider);
  return (
    models.find((model) => !model.isCustom)?.slug ??
    models[0]?.slug ??
    DEFAULT_MODEL_BY_PROVIDER[provider]
  );
}

/**
 * Returns the first provider snapshot that is enabled and has status "ready",
 * or `undefined` if no provider has completed probing successfully yet.
 */
export function getFirstReadyProvider(
  providers: ReadonlyArray<ServerProvider>,
): ServerProvider | undefined {
  return providers.find(
    (p) =>
      p.provider !== "opencodeV2" && p.provider !== "opencode" && p.enabled && p.status === "ready",
  );
}

/**
 * Returns a default `ModelSelection` based on the first ready provider.
 * If no provider is ready yet, falls back to the first enabled provider
 * in snapshot order, then to the first entry in SELECTABLE_PROVIDER_KINDS.
 *
 * This is used when creating new projects/threads before the user has
 * made an explicit model choice.
 */
export function getDefaultModelSelection(providers: ReadonlyArray<ServerProvider>): ModelSelection {
  const ready = getFirstReadyProvider(providers);
  if (ready) {
    const firstModel = ready.models[0];
    const model = firstModel?.slug ?? DEFAULT_MODEL_BY_PROVIDER[ready.provider];
    return buildModelSelection(ready.provider, model, firstModel?.subProviderID);
  }
  const firstEnabled = providers.find(
    (p) => p.provider !== "opencodeV2" && p.provider !== "opencode" && p.enabled,
  );
  if (firstEnabled) {
    const firstModel = firstEnabled.models[0];
    const model = firstModel?.slug ?? DEFAULT_MODEL_BY_PROVIDER[firstEnabled.provider];
    return buildModelSelection(firstEnabled.provider, model, firstModel?.subProviderID);
  }
  // No providers in snapshot yet — use first PROVIDER_KIND as last resort.
  const fallbackProvider = SELECTABLE_PROVIDER_KINDS[0]!;
  return { provider: fallbackProvider, model: DEFAULT_MODEL_BY_PROVIDER[fallbackProvider] };
}

function buildModelSelection(
  provider: ProviderKind,
  model: string,
  subProviderID: string | undefined,
): ModelSelection {
  if (
    (provider === "pi" ||
      provider === "ohMyPi" ||
      provider === "opencode" ||
      provider === "opencodeV2") &&
    subProviderID
  ) {
    return { provider, model, subProviderID } as ModelSelection;
  }
  return { provider, model };
}

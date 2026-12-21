import { type ProviderKind, type ServerProvider } from "@bigbud/contracts";

import { PROVIDER_DESCRIPTORS } from "../../components/chat/provider/providerDescriptors";

export function isComposerProviderVisible(
  provider: ProviderKind,
  hiddenProviders: ReadonlyArray<ProviderKind>,
): boolean {
  return provider !== "opencode" && !hiddenProviders.includes(provider);
}

export function getVisibleComposerProviders(
  hiddenProviders: ReadonlyArray<ProviderKind>,
): ReadonlyArray<ProviderKind> {
  return PROVIDER_DESCRIPTORS.map((descriptor) => descriptor.provider).filter((provider) =>
    isComposerProviderVisible(provider, hiddenProviders),
  );
}

/** Only the provider and recency of a recently used model matter for picking a default. */
export interface ComposerProviderUsage {
  readonly provider: ProviderKind;
  readonly lastUsedAt: string;
}

/**
 * Pick the composer's provider when nothing explicit (thread, project or draft) chose one.
 *
 * Providers that have loaded (enabled and ready) win, so a new chat never waits on a slow probe.
 * Among them the most recently used provider comes first, then signed-in (subscription)
 * providers, then descriptor order. Enabled providers that loaded with a warning are next,
 * ranked the same way. With nothing loaded, the first visible provider in descriptor
 * (alphabetical) order is the default. OpenCode V2 needs explicit consent, so it is never
 * picked automatically.
 */
export function getComposerProviderFallback(
  providers: ReadonlyArray<ServerProvider>,
  hiddenProviders: ReadonlyArray<ProviderKind>,
  recentUsages: ReadonlyArray<ComposerProviderUsage> = [],
): ProviderKind | null {
  const visibleProviders = getVisibleComposerProviders(hiddenProviders).filter(
    (provider) => provider !== "opencodeV2",
  );
  if (visibleProviders.length === 0) return null;

  const providerByKind = new Map(providers.map((provider) => [provider.provider, provider]));
  const lastUsedAt = new Map<ProviderKind, number>();
  for (const usage of recentUsages) {
    const time = Date.parse(usage.lastUsedAt);
    if (Number.isFinite(time) && time > (lastUsedAt.get(usage.provider) ?? -Infinity))
      lastUsedAt.set(usage.provider, time);
  }
  // Stable sort keeps descriptor order as the final tie-breaker.
  const ranked = visibleProviders.toSorted((left, right) => {
    const recency = (lastUsedAt.get(right) ?? -Infinity) - (lastUsedAt.get(left) ?? -Infinity);
    if (recency !== 0 && !Number.isNaN(recency)) return recency;
    return (
      Number(isSignedIn(providerByKind.get(right))) - Number(isSignedIn(providerByKind.get(left)))
    );
  });
  return (
    ranked.find((provider) => {
      const snapshot = providerByKind.get(provider);
      return snapshot?.enabled && snapshot.status === "ready";
    }) ??
    ranked.find((provider) => providerByKind.get(provider)?.enabled) ??
    visibleProviders[0]!
  );
}

function isSignedIn(snapshot: ServerProvider | undefined): boolean {
  return snapshot?.auth.status === "authenticated";
}

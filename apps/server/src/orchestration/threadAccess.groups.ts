/**
 * The mode groups a thread's provider publishes, for access following.
 *
 * Live groups come from the provider registry, as the client command normaliser reads them;
 * without a registry (tests, early startup) the provider's seed groups apply.
 *
 * @module threadAccess.groups
 */
import type { ProviderKind } from "@bigbud/contracts";
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";
import { Effect, Option } from "effect";

import { PROVIDER_MODE_SEEDS } from "../provider/providerModeGroups.ts";
import { qualifiedModeGroups } from "../provider/providerModeDiscovery.ts";
import { ProviderRegistry } from "../provider/Services/ProviderRegistry.ts";

const isSeededProvider = (provider: string): provider is ProviderKind =>
  Object.hasOwn(PROVIDER_MODE_SEEDS, provider);

/** The provider's seed groups; none for a retired or unknown provider. */
export function seedAccessGroups(provider: string): ReadonlyArray<ServerProviderModeGroup> {
  return isSeededProvider(provider) ? qualifiedModeGroups(provider) : [];
}

/** The provider's current groups: the registry's published ones, else its seed groups. */
export const currentAccessGroups = Effect.fn("currentAccessGroups")(function* (provider: string) {
  const registry = yield* Effect.serviceOption(ProviderRegistry);
  if (Option.isNone(registry)) return seedAccessGroups(provider);
  return (
    (yield* registry.value.getProviders).find((entry) => entry.provider === provider)?.modeGroups ??
    []
  );
});

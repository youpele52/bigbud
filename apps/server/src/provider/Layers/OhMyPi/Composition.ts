import { Effect, Layer } from "effect";
import type { OptionalProviderRegistration } from "../../ProviderRegistration.ts";
import { OhMyPiAdapter, OhMyPiAdapterLive } from "./Adapter.ts";
import { OhMyPiProvider, OhMyPiProviderLive } from "./Provider.ts";

export const OH_MY_PI_PROVIDER_CAPABILITIES = {
  supportsRemoteProviderRuntime: true,
  supportsLocalRuntimeRemoteWorkspace: false,
  toolInjectionMode: "custom-tools",
  needsBuiltinsDisabled: false,
  compactionBehavior: "signaled",
  tokenUsageSemantics: "cumulative-only",
  sessionHistorySemantics: "persistent",
} as const;

export const OhMyPiImplementationLive = Layer.merge(OhMyPiAdapterLive, OhMyPiProviderLive);

export const makeOhMyPiRegistration = Effect.gen(function* () {
  const providerService = yield* OhMyPiProvider;
  const adapterService = yield* OhMyPiAdapter;
  return {
    provider: "ohMyPi",
    providerService,
    adapterService,
    capabilities: OH_MY_PI_PROVIDER_CAPABILITIES,
  } satisfies OptionalProviderRegistration;
});

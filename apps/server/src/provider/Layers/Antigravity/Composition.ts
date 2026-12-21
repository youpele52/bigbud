/**
 * Antigravity optional-provider composition (plan Phase 3, composition 1–2).
 *
 * Registration is always composed; settings (disabled by default) control availability.
 * Local runtimes and workspaces only, orchestration tools through MCP, persistent native history.
 *
 * Structure follows `Layers/Muse/Composition.ts`.
 *
 * @module AntigravityComposition
 */
import { Effect, Layer } from "effect";

import type {
  OptionalProviderRegistration,
  ProviderCapabilities,
} from "../../ProviderRegistration.ts";
import { AntigravityAdapter } from "../../Services/Antigravity/Adapter.ts";
import { AntigravityProvider } from "../../Services/Antigravity/Provider.ts";
import { AntigravityAdapterLive } from "./Adapter.ts";
import { AntigravityProviderLive } from "./Provider.ts";

export const ANTIGRAVITY_PROVIDER_CAPABILITIES: ProviderCapabilities = {
  supportsRemoteProviderRuntime: false,
  supportsLocalRuntimeRemoteWorkspace: false,
  toolInjectionMode: "mcp",
  needsBuiltinsDisabled: false,
  compactionBehavior: "unknown",
  tokenUsageSemantics: "unavailable",
  sessionHistorySemantics: "persistent",
};

/** The adapter reports live config options and sign-in state to the provider service. */
export const AntigravityImplementationLive = AntigravityAdapterLive.pipe(
  Layer.provideMerge(AntigravityProviderLive),
);

export const makeAntigravityRegistration = Effect.gen(function* () {
  const providerService = yield* AntigravityProvider;
  const adapterService = yield* AntigravityAdapter;
  return {
    provider: "antigravity",
    providerService,
    adapterService,
    capabilities: ANTIGRAVITY_PROVIDER_CAPABILITIES,
  } satisfies OptionalProviderRegistration;
});

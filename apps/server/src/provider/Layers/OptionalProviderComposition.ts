import { Effect, Layer } from "effect";

import {
  OptionalProviderRegistrations,
  type OptionalProviderRegistration,
} from "../ProviderRegistration.ts";
import { OhMyPiImplementationLive, makeOhMyPiRegistration } from "./OhMyPi/Composition.ts";
import { CliProxyCompositionLive } from "./CliProxy/Composition.ts";
import { makeMuseRegistration, MuseImplementationLive } from "./Muse/Composition.ts";
import {
  AntigravityImplementationLive,
  makeAntigravityRegistration,
} from "./Antigravity/Composition.ts";
import { makeDormantOpencodeV2Adapter } from "./OpencodeV2/Adapter.ts";
import { makeDormantOpencodeV2Provider } from "./OpencodeV2/Provider.ts";
import { makeV2ApplicationRegistration } from "./OpencodeV2/Application.composition.ts";
import { ProviderTurnAdmissionsLive } from "../../persistence/Layers/ProviderTurnAdmissions.ts";
import { OpencodeV2SharedBindingsLive } from "../../persistence/Layers/OpencodeV2SharedBindings.ts";

/** One aggregate registration service; optional providers cannot replace each other. */
export function appendDormantOpencodeV2(
  registrations: ReadonlyArray<OptionalProviderRegistration>,
  enabled: boolean,
): ReadonlyArray<OptionalProviderRegistration> {
  if (!enabled) return registrations;
  if (registrations.some((registration) => registration.provider === "opencodeV2")) {
    throw new Error("OpenCode v2 is already registered.");
  }
  return [
    ...registrations,
    {
      provider: "opencodeV2",
      providerService: makeDormantOpencodeV2Provider(),
      adapterService: makeDormantOpencodeV2Adapter(),
      capabilities: {
        supportsRemoteProviderRuntime: false,
        supportsLocalRuntimeRemoteWorkspace: false,
        toolInjectionMode: "mcp",
        needsBuiltinsDisabled: true,
        compactionBehavior: "unknown",
        tokenUsageSemantics: "unavailable",
        sessionHistorySemantics: "unknown",
      },
    },
  ];
}

export const composeOptionalProviders = Effect.fn("composeOptionalProviders")(function* (
  registrations: ReadonlyArray<OptionalProviderRegistration>,
  _environment: NodeJS.ProcessEnv = process.env,
) {
  if (registrations.some((registration) => registration.provider === "opencodeV2"))
    throw new Error("OpenCode v2 is already registered.");
  return [...registrations, yield* makeV2ApplicationRegistration()];
});

/** Append one optional registration once; existing registrations survive unchanged. */
function appendOptionalRegistration(
  registrations: ReadonlyArray<OptionalProviderRegistration>,
  registration: OptionalProviderRegistration,
  displayName: string,
): ReadonlyArray<OptionalProviderRegistration> {
  if (registrations.some((existing) => existing.provider === registration.provider)) {
    throw new Error(`${displayName} is already registered.`);
  }
  return [...registrations, registration];
}

/** Append the Muse optional registration; existing registrations survive unchanged. */
export function appendMuseRegistration(
  registrations: ReadonlyArray<OptionalProviderRegistration>,
  muse: OptionalProviderRegistration,
): ReadonlyArray<OptionalProviderRegistration> {
  return appendOptionalRegistration(registrations, muse, "Muse");
}

/** Append the Antigravity optional registration; existing registrations survive unchanged. */
export function appendAntigravityRegistration(
  registrations: ReadonlyArray<OptionalProviderRegistration>,
  antigravity: OptionalProviderRegistration,
): ReadonlyArray<OptionalProviderRegistration> {
  return appendOptionalRegistration(registrations, antigravity, "Antigravity");
}

export const OptionalProviderCompositionLive = Layer.effect(
  OptionalProviderRegistrations,
  Effect.gen(function* () {
    const registrations = yield* OptionalProviderRegistrations;
    const composed = yield* composeOptionalProviders(registrations);
    const withMuse = appendMuseRegistration(composed, yield* makeMuseRegistration);
    const withAntigravity = appendAntigravityRegistration(
      withMuse,
      yield* makeAntigravityRegistration,
    );
    return appendOptionalRegistration(withAntigravity, yield* makeOhMyPiRegistration, "oh-my-pi");
  }),
).pipe(
  Layer.provide(CliProxyCompositionLive),
  Layer.provide(MuseImplementationLive),
  Layer.provide(OhMyPiImplementationLive),
  Layer.provide(AntigravityImplementationLive),
  Layer.provide(Layer.merge(ProviderTurnAdmissionsLive, OpencodeV2SharedBindingsLive)),
);

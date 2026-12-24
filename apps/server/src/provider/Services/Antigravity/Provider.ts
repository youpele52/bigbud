/**
 * AntigravityProvider - provider snapshot service for `agy acp`.
 *
 * Besides the managed snapshot, the adapter reports what live sessions learn: config options
 * (models and per-model thinking levels; never a model's default level) and a sign-in-required
 * failure, which marks the provider unauthenticated without spawning anything.
 *
 * @module AntigravityProvider
 */
import { Context, type Effect } from "effect";
import type * as EffectAcpSchema from "effect-acp/schema";

import type { ServerProviderShape } from "../ServerProvider.ts";

export interface AntigravityProviderShape extends ServerProviderShape {
  readonly observeSessionConfigOptions: (
    configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption>,
  ) => Effect.Effect<void>;
  readonly reportSignInRequired: Effect.Effect<void>;
}

export class AntigravityProvider extends Context.Service<
  AntigravityProvider,
  AntigravityProviderShape
>()("bigbud/provider/Services/AntigravityProvider") {}

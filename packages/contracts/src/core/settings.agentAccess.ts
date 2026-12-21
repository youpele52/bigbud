/**
 * Saved agent-access defaults (provider-native modes plan, settled decision 7).
 *
 * `defaultAgentAccess` is the bigbud-wide level chosen at first launch; every provider
 * starts new threads from its equivalent. `providerModeDefaults` holds per-provider
 * overrides set in Settings → Providers. Overrides are arrays so a settings patch
 * (deep-merged on the server) replaces them whole; `null` means "Use bigbud default".
 * A composer change never writes here: it only affects its thread.
 *
 * @module settings.agentAccess
 */
import { Effect, Schema } from "effect";

import { DEFAULT_RUNTIME_MODE } from "../constants/runtime.constant";
import { RuntimeMode } from "../orchestration/orchestration.provider";
import { TrimmedNonEmptyString } from "./baseSchemas";

export const ProviderModeDefaultEntry = Schema.Struct({
  group: TrimmedNonEmptyString,
  option: TrimmedNonEmptyString,
  base: Schema.optional(TrimmedNonEmptyString),
});
export type ProviderModeDefaultEntry = typeof ProviderModeDefaultEntry.Type;

/** Keyed by provider kind; unknown keys are ignored when resolving defaults. */
export const ProviderModeDefaults = Schema.Record(
  TrimmedNonEmptyString,
  Schema.NullOr(Schema.Array(ProviderModeDefaultEntry)),
);
export type ProviderModeDefaults = typeof ProviderModeDefaults.Type;

export const AgentAccessSettingsFields = {
  defaultAgentAccess: RuntimeMode.pipe(
    Schema.withDecodingDefault(Effect.sync(() => DEFAULT_RUNTIME_MODE)),
  ),
  providerModeDefaults: ProviderModeDefaults.pipe(
    Schema.withDecodingDefault(Effect.sync(() => ({}))),
  ),
};

export const AgentAccessSettingsPatchFields = {
  defaultAgentAccess: Schema.optionalKey(RuntimeMode),
  providerModeDefaults: Schema.optionalKey(ProviderModeDefaults),
};

/** Client-side flag: the first-launch agent access question was answered or skipped. */
export const AgentAccessClientSettingsFields = {
  hasSeenAgentAccessPrompt: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.sync(() => false)),
  ),
};

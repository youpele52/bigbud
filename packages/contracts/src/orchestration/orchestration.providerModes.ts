/**
 * A thread's selection among the mode groups its provider publishes.
 *
 * Keys are group ids (`ServerProviderModeGroup.id`). `base` is only present for a
 * plan-tagged option inside a group that also carries access (Claude's single list):
 * it is the option to return to when planning ends, and the option whose access
 * tags count while planning.
 *
 * @module orchestration.providerModes
 */
import { Schema } from "effect";

import { TrimmedNonEmptyString } from "../core/baseSchemas";

export const ProviderModeSelectionEntry = Schema.Struct({
  option: TrimmedNonEmptyString,
  base: Schema.optional(TrimmedNonEmptyString),
});
export type ProviderModeSelectionEntry = typeof ProviderModeSelectionEntry.Type;

export const ProviderModeSelection = Schema.Record(
  TrimmedNonEmptyString,
  ProviderModeSelectionEntry,
);
export type ProviderModeSelection = typeof ProviderModeSelection.Type;

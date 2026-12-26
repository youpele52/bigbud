/**
 * Mode groups a provider publishes for the composer, discovered like its models.
 *
 * Each group is shown as its own radio list under the provider's own wording.
 * `origin: "bigbud"` marks the fallback Permissions list for providers without native
 * permission levels. Every option carries two access tags so unknown native modes
 * stay safe in both directions: `grantsAccess` is what the option proves for
 * bigbud's own gates (unknown → `approval-required`), and `requiresAccess` is what a
 * caller must hold to select it under a ceiling (unknown → `full-access`).
 *
 * @module server.providerModes
 */
import { Schema } from "effect";

import { TrimmedNonEmptyString } from "../core/baseSchemas";
import { RuntimeMode } from "../orchestration/orchestration.provider";

export const ServerProviderModeOrigin = Schema.Literals(["native", "bigbud"]);
export type ServerProviderModeOrigin = typeof ServerProviderModeOrigin.Type;

export const ServerProviderModeSource = Schema.Literals(["seed", "live", "cache"]);
export type ServerProviderModeSource = typeof ServerProviderModeSource.Type;

/** How a change to this group reaches a running provider session. */
export const ServerProviderModeApply = Schema.Literals([
  "in-session",
  "next-turn",
  "restart-session",
]);
export type ServerProviderModeApply = typeof ServerProviderModeApply.Type;

export const ServerProviderModeOption = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  description: Schema.optional(TrimmedNonEmptyString),
  isDefault: Schema.optional(Schema.Boolean),
  available: Schema.optional(Schema.Boolean),
  unavailableReason: Schema.optional(TrimmedNonEmptyString),
  grantsAccess: RuntimeMode,
  requiresAccess: RuntimeMode,
  interaction: Schema.optional(Schema.Literal("plan")),
});
export type ServerProviderModeOption = typeof ServerProviderModeOption.Type;

/**
 * Key of `legacySelection`: `"<runtimeMode>:<interactionMode>"`. A missing key means
 * the provider does not run that legacy combination.
 */
export const ServerProviderModeLegacyKey = TrimmedNonEmptyString;

export const ServerProviderModeGroup = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  origin: ServerProviderModeOrigin,
  source: ServerProviderModeSource,
  apply: ServerProviderModeApply,
  /** True when the group's options express a permission level. */
  carriesAccess: Schema.Boolean,
  /**
   * True when the plan option sits on top of the others (its `base`), so clients show it
   * in a Mode list of its own. Selections keep naming this one group either way.
   */
  separatePlan: Schema.optional(Schema.Boolean),
  options: Schema.Array(ServerProviderModeOption),
  /** Today's legacy-enum mapping published as data, so clients need no adapter. */
  legacySelection: Schema.Record(ServerProviderModeLegacyKey, TrimmedNonEmptyString),
});
export type ServerProviderModeGroup = typeof ServerProviderModeGroup.Type;

export const ServerProviderModeGroups = Schema.Array(ServerProviderModeGroup);
export type ServerProviderModeGroups = typeof ServerProviderModeGroups.Type;

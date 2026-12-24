/**
 * Builder for a provider's native access-carrying list (permission profiles).
 *
 * Unlike a native Mode list, each option here expresses a permission level, so every
 * option carries its own `grantsAccess` / `requiresAccess`. The legacy mapping names,
 * per bigbud access level, the profile the adapter runs today; levels the adapter does
 * not run are left out so `selectionFromLegacy` reports them as unsupported.
 *
 * @module providerModeGroups.nativeAccess
 */
import { PROVIDER_INTERACTION_MODES, RUNTIME_MODES, type RuntimeMode } from "@bigbud/contracts";
import type {
  ServerProviderModeApply,
  ServerProviderModeGroup,
  ServerProviderModeOption,
  ServerProviderModeSource,
} from "@bigbud/contracts/server/server.providerModes.ts";
import { legacyModeKey } from "@bigbud/shared/providerModes";

export interface NativeAccessChoice {
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
  /** The bigbud level this profile proves; never more than the profile really allows. */
  readonly grantsAccess: RuntimeMode;
  /** The bigbud level needed to choose it (ceilings); defaults to `grantsAccess`. */
  readonly requiresAccess?: RuntimeMode | undefined;
  readonly available?: boolean | undefined;
  readonly unavailableReason?: string | undefined;
}

export function nativeAccessGroup(input: {
  readonly id?: string;
  readonly label?: string;
  readonly source: ServerProviderModeSource;
  readonly apply: ServerProviderModeApply;
  readonly choices: ReadonlyArray<NativeAccessChoice>;
  readonly defaultId: string;
  /** The profile each bigbud access level runs today; absent levels are unsupported. */
  readonly legacyProfiles: Partial<Readonly<Record<RuntimeMode, string>>>;
  /** False when the provider rejects bigbud's plan value (no plan keys are published). */
  readonly planSupported: boolean;
}): ServerProviderModeGroup {
  const options: Array<ServerProviderModeOption> = input.choices.map((choice) => ({
    id: choice.id,
    label: choice.label,
    ...(choice.description ? { description: choice.description } : {}),
    ...(choice.id === input.defaultId ? { isDefault: true } : {}),
    ...(choice.available === false ? { available: false } : {}),
    ...(choice.unavailableReason ? { unavailableReason: choice.unavailableReason } : {}),
    grantsAccess: choice.grantsAccess,
    requiresAccess: choice.requiresAccess ?? choice.grantsAccess,
  }));
  const legacySelection: Record<string, string> = {};
  for (const runtimeMode of RUNTIME_MODES) {
    const profile = input.legacyProfiles[runtimeMode];
    if (profile === undefined) continue;
    for (const interactionMode of PROVIDER_INTERACTION_MODES) {
      if (interactionMode === "plan" && !input.planSupported) continue;
      legacySelection[legacyModeKey(runtimeMode, interactionMode)] = profile;
    }
  }
  return {
    id: input.id ?? "permissions",
    label: input.label ?? "Permissions",
    origin: "native",
    source: input.source,
    apply: input.apply,
    carriesAccess: true,
    options,
    legacySelection,
  };
}

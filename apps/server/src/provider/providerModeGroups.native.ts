/**
 * Builder for a provider's native Mode list (a list without a permission meaning).
 *
 * Each native list publishes which option bigbud's legacy values select: Chat selects the
 * provider's default option and Plan its plan option, at every access level. Options the
 * legacy values never pick (Copilot Autopilot, Devin Smart, OpenCode custom agents) are
 * still selectable; the composer then sends the selection itself.
 *
 * @module providerModeGroups.native
 */
import { RUNTIME_MODES, type RuntimeMode } from "@bigbud/contracts";
import type {
  ServerProviderModeApply,
  ServerProviderModeGroup,
  ServerProviderModeOption,
  ServerProviderModeSource,
} from "@bigbud/contracts/server/server.providerModes.ts";
import { legacyModeKey } from "@bigbud/shared/providerModes";

export interface NativeModeChoice {
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
  readonly interaction?: "plan" | undefined;
  /** The bigbud level needed to choose this option (delegation ceilings); default Supervised. */
  readonly requiresAccess?: RuntimeMode | undefined;
  readonly available?: boolean | undefined;
  readonly unavailableReason?: string | undefined;
}

export function nativeModeGroup(input: {
  readonly id?: string;
  readonly label?: string;
  readonly source: ServerProviderModeSource;
  readonly apply: ServerProviderModeApply;
  readonly choices: ReadonlyArray<NativeModeChoice>;
  readonly defaultId: string;
  /** The option bigbud's Plan selects; absent when the provider has no plan option. */
  readonly planId?: string | undefined;
}): ServerProviderModeGroup {
  const options: Array<ServerProviderModeOption> = input.choices.map((choice) => ({
    id: choice.id,
    label: choice.label,
    ...(choice.description ? { description: choice.description } : {}),
    ...(choice.id === input.defaultId ? { isDefault: true } : {}),
    ...(choice.available === false ? { available: false } : {}),
    ...(choice.unavailableReason ? { unavailableReason: choice.unavailableReason } : {}),
    grantsAccess: "approval-required",
    requiresAccess: choice.requiresAccess ?? "approval-required",
    ...(choice.interaction ? { interaction: choice.interaction } : {}),
  }));
  const legacySelection: Record<string, string> = {};
  for (const runtimeMode of RUNTIME_MODES) {
    legacySelection[legacyModeKey(runtimeMode, "default")] = input.defaultId;
    if (input.planId !== undefined) {
      legacySelection[legacyModeKey(runtimeMode, "plan")] = input.planId;
    }
  }
  return {
    id: input.id ?? "mode",
    label: input.label ?? "Mode",
    origin: "native",
    source: input.source,
    apply: input.apply,
    carriesAccess: false,
    options,
    legacySelection,
  };
}

/** The selected option of a native group, or undefined when the selection does not name one. */
export const selectedNativeOption = (
  selection: Readonly<Record<string, { readonly option: string }>> | undefined,
  groupId = "mode",
): string | undefined => selection?.[groupId]?.option;

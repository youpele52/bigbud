import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";
import {
  selectionFromLegacy,
  validateProviderModeSelection,
  findModeOption,
  type DerivedProviderModes,
} from "./providerModes";

/** A legacy one-axis edit must not erase unrelated native options or a plan's base. */
export function mergeLegacyProviderModes(
  groups: readonly ServerProviderModeGroup[],
  current: DerivedProviderModes & {
    readonly providerModeSelection?: ProviderModeSelection | null | undefined;
  },
  next: DerivedProviderModes,
) {
  const mapped = selectionFromLegacy(groups, next.runtimeMode, next.interactionMode);
  if (
    !mapped ||
    !current.providerModeSelection ||
    validateProviderModeSelection(groups, current.providerModeSelection).length
  )
    return mapped;
  const merged = { ...mapped };
  for (const group of groups) {
    const entry = current.providerModeSelection[group.id];
    const target = mapped[group.id];
    if (!entry || !target) continue;
    if (group.carriesAccess && current.runtimeMode !== next.runtimeMode) continue;
    const plan = findModeOption(group, entry.option)?.interaction === "plan";
    if (
      current.interactionMode === next.interactionMode ||
      !group.options.some((option) => option.interaction === "plan")
    )
      merged[group.id] = entry;
    else if (plan && entry.base) merged[group.id] = { option: entry.base };
    else if (
      !plan &&
      group.carriesAccess &&
      findModeOption(group, target.option)?.interaction === "plan"
    )
      merged[group.id] = { option: target.option, base: entry.option };
  }
  return merged;
}

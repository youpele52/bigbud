import type {
  ProviderInteractionMode,
  RuntimeMode,
} from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";
import {
  defaultModeOption,
  deriveProviderModes,
  findModeOption,
  providerModeSelectionsEqual,
  selectionFromLegacy,
  validateProviderModeSelection,
  type DerivedProviderModes,
} from "@bigbud/shared/providerModes";

export interface PartitionedModeGroups {
  /** Groups without a permission meaning, shown where the Mode list used to be. */
  readonly modeGroups: ReadonlyArray<ServerProviderModeGroup>;
  /** Access-carrying groups, shown where the Access list used to be. */
  readonly accessGroups: ReadonlyArray<ServerProviderModeGroup>;
}

export function partitionModeGroups(
  groups: ReadonlyArray<ServerProviderModeGroup>,
): PartitionedModeGroups {
  return {
    modeGroups: groups.filter((group) => !group.carriesAccess),
    accessGroups: groups.filter((group) => group.carriesAccess),
  };
}

/**
 * The selection the composer shows for a thread's legacy values. A combination the
 * provider does not run falls back to each group's default option.
 */
export function resolveComposerModeSelection(
  groups: ReadonlyArray<ServerProviderModeGroup>,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
): ProviderModeSelection {
  const fromLegacy = selectionFromLegacy(groups, runtimeMode, interactionMode);
  if (fromLegacy) return fromLegacy;
  const selection: Record<string, { option: string }> = {};
  for (const group of groups) {
    const fallback =
      group.legacySelection[`${runtimeMode}:default`] ?? defaultModeOption(group)?.id;
    if (fallback !== undefined) selection[group.id] = { option: fallback };
  }
  return selection;
}

/**
 * Applies one option change. Entering a plan option in an access-carrying group
 * remembers the previous option as its `base`; leaving plan drops it.
 */
export function applyModeOptionChange(
  groups: ReadonlyArray<ServerProviderModeGroup>,
  selection: ProviderModeSelection,
  groupId: string,
  optionId: string,
): ProviderModeSelection {
  const group = groups.find((candidate) => candidate.id === groupId);
  const option = group ? findModeOption(group, optionId) : undefined;
  if (!group || !option || option.available === false) return selection;
  const previous = selection[groupId];
  const previousOption = findModeOption(group, previous?.option);
  if (option.interaction === "plan" && group.carriesAccess) {
    const base =
      previousOption?.interaction === "plan" ? previous?.base : (previous?.option ?? undefined);
    return { ...selection, [groupId]: base ? { option: optionId, base } : { option: optionId } };
  }
  return { ...selection, [groupId]: { option: optionId } };
}

/** The legacy values a composer change should dispatch, or `null` when nothing changes. */
export function legacyChangeForSelection(
  groups: ReadonlyArray<ServerProviderModeGroup>,
  selection: ProviderModeSelection,
  current: DerivedProviderModes,
): Partial<DerivedProviderModes> | null {
  const derived = deriveProviderModes(groups, selection);
  const change: { runtimeMode?: RuntimeMode; interactionMode?: ProviderInteractionMode } = {};
  if (derived.runtimeMode !== current.runtimeMode) change.runtimeMode = derived.runtimeMode;
  if (derived.interactionMode !== current.interactionMode) {
    change.interactionMode = derived.interactionMode;
  }
  return Object.keys(change).length > 0 ? change : null;
}

/**
 * The selection the menu shows: the stored one while it agrees with the legacy values and
 * the provider's groups, otherwise the legacy translation.
 */
export function displayedModeSelection(
  groups: ReadonlyArray<ServerProviderModeGroup>,
  stored: ProviderModeSelection | null | undefined,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
): ProviderModeSelection {
  if (stored && validateProviderModeSelection(groups, stored).length === 0) {
    const derived = deriveProviderModes(groups, stored);
    if (derived.runtimeMode === runtimeMode && derived.interactionMode === interactionMode) {
      return stored;
    }
  }
  return resolveComposerModeSelection(groups, runtimeMode, interactionMode);
}

/** Whether the legacy values alone cannot reproduce this selection. */
export function selectionNeedsNativeCommand(
  groups: ReadonlyArray<ServerProviderModeGroup>,
  selection: ProviderModeSelection,
): boolean {
  const derived = deriveProviderModes(groups, selection);
  return !providerModeSelectionsEqual(
    selectionFromLegacy(groups, derived.runtimeMode, derived.interactionMode),
    selection,
  );
}

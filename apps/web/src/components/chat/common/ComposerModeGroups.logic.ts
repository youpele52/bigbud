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

const PLAN_OFF_OPTION_ID = "default";
const planListId = (group: ServerProviderModeGroup) => `${group.id}:plan`;
const planOption = (group: ServerProviderModeGroup) =>
  group.separatePlan ? group.options.find((option) => option.interaction === "plan") : undefined;

/** The lists to show: a `separatePlan` group becomes a Mode list and its remaining options. */
export function displayModeGroups(
  groups: ReadonlyArray<ServerProviderModeGroup>,
): ReadonlyArray<ServerProviderModeGroup> {
  return groups.flatMap((group) => {
    const plan = planOption(group);
    if (!plan) return [group];
    return [
      {
        ...group,
        id: planListId(group),
        label: "Mode",
        carriesAccess: false,
        options: [
          {
            id: PLAN_OFF_OPTION_ID,
            label: "Default",
            description: "Works on your request directly",
            isDefault: true,
            grantsAccess: "approval-required",
            requiresAccess: "approval-required",
          },
          plan,
        ],
        legacySelection: {},
      },
      { ...group, options: group.options.filter((option) => option !== plan) },
    ];
  });
}

/** The option a `separatePlan` group returns to when planning ends. */
const optionUnderPlan = (group: ServerProviderModeGroup, selection: ProviderModeSelection) =>
  selection[group.id]?.base ?? defaultModeOption(group)?.id;

/** A stored selection as shown by `displayModeGroups`; changes go to `applyModeOptionChange`. */
export function displayModeSelection(
  groups: ReadonlyArray<ServerProviderModeGroup>,
  selection: ProviderModeSelection,
): ProviderModeSelection {
  const shown: Record<string, ProviderModeSelection[string]> = { ...selection };
  for (const group of groups) {
    const plan = planOption(group);
    if (!plan || !selection[group.id]) continue;
    const planning = selection[group.id]?.option === plan.id;
    shown[planListId(group)] = { option: planning ? plan.id : PLAN_OFF_OPTION_ID };
    const under = optionUnderPlan(group, selection);
    if (planning && under) shown[group.id] = { option: under };
  }
  return shown;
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
 * remembers the previous option as its `base`; leaving plan drops it. For a `separatePlan`
 * group, `groupId` may name its Mode list, and a permission chosen while planning changes
 * the `base` and keeps Plan on.
 */
export function applyModeOptionChange(
  groups: ReadonlyArray<ServerProviderModeGroup>,
  selection: ProviderModeSelection,
  groupId: string,
  optionId: string,
): ProviderModeSelection {
  const planned = groups.find(
    (candidate) => planOption(candidate) && planListId(candidate) === groupId,
  );
  if (planned) {
    if (optionId !== PLAN_OFF_OPTION_ID)
      return applyModeOptionChange(groups, selection, planned.id, optionId);
    if (selection[planned.id]?.option !== planOption(planned)?.id) return selection;
    const under = optionUnderPlan(planned, selection);
    return under ? { ...selection, [planned.id]: { option: under } } : selection;
  }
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
  if (group.separatePlan && previous && previousOption?.interaction === "plan") {
    return { ...selection, [groupId]: { option: previous.option, base: optionId } };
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

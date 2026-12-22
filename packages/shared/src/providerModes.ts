/**
 * Pure provider-mode logic shared by the server, web and mobile clients.
 *
 * A provider publishes mode groups; a thread holds a selection among them. bigbud's
 * own gates keep reading the two legacy values (`runtimeMode`, `interactionMode`),
 * which are always derived from the selection here — never computed separately.
 *
 * @module providerModes
 */
import type {
  ProviderInteractionMode,
  RuntimeMode,
} from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import type { ProviderKind, ServerProvider, ServerSettings } from "@bigbud/contracts";
import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import type {
  ServerProviderModeGroup,
  ServerProviderModeOption,
} from "@bigbud/contracts/server/server.providerModes.ts";

/** Least to most permissive. */
export const RUNTIME_MODE_RANK: Readonly<Record<RuntimeMode, number>> = {
  "approval-required": 0,
  "auto-accept-edits": 1,
  "full-access": 2,
};

const RUNTIME_MODES_ASCENDING: ReadonlyArray<RuntimeMode> = [
  "approval-required",
  "auto-accept-edits",
  "full-access",
];

export interface DerivedProviderModes {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

export const legacyModeKey = (
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
): string => `${runtimeMode}:${interactionMode}`;

export const lowerRuntimeMode = (left: RuntimeMode, right: RuntimeMode): RuntimeMode =>
  RUNTIME_MODE_RANK[left] <= RUNTIME_MODE_RANK[right] ? left : right;

export const higherRuntimeMode = (left: RuntimeMode, right: RuntimeMode): RuntimeMode =>
  RUNTIME_MODE_RANK[left] >= RUNTIME_MODE_RANK[right] ? left : right;

export function findModeOption(
  group: ServerProviderModeGroup,
  optionId: string | undefined,
): ServerProviderModeOption | undefined {
  if (optionId === undefined) return undefined;
  return group.options.find((option) => option.id === optionId);
}

/** The group's default option: the flagged default, else the first available option. */
export function defaultModeOption(
  group: ServerProviderModeGroup,
): ServerProviderModeOption | undefined {
  return (
    group.options.find((option) => option.isDefault === true && option.available !== false) ??
    group.options.find((option) => option.available !== false) ??
    group.options[0]
  );
}

/** The option whose access tags count for a group, honouring a plan option's `base`. */
function accessOption(
  group: ServerProviderModeGroup,
  selection: ProviderModeSelection,
): ServerProviderModeOption | undefined {
  const entry = selection[group.id];
  const selected = findModeOption(group, entry?.option) ?? defaultModeOption(group);
  if (selected?.interaction === "plan" && entry?.base !== undefined) {
    return findModeOption(group, entry.base) ?? selected;
  }
  return selected;
}

/**
 * Derives bigbud's two legacy values from a selection. A provider is only as open as
 * its tightest access-carrying group; plan wins if any selected option is a plan option.
 * Without any access-carrying group the result is the least permissive level.
 */
export function deriveProviderModes(
  groups: ReadonlyArray<ServerProviderModeGroup>,
  selection: ProviderModeSelection,
): DerivedProviderModes {
  let runtimeMode: RuntimeMode | undefined;
  let interactionMode: ProviderInteractionMode = "default";
  for (const group of groups) {
    const selected = findModeOption(group, selection[group.id]?.option) ?? defaultModeOption(group);
    if (selected?.interaction === "plan") interactionMode = "plan";
    if (!group.carriesAccess) continue;
    const option = accessOption(group, selection);
    const grants = option?.grantsAccess ?? "approval-required";
    runtimeMode = runtimeMode === undefined ? grants : lowerRuntimeMode(runtimeMode, grants);
  }
  return { runtimeMode: runtimeMode ?? "approval-required", interactionMode };
}

/** The most permissive `requiresAccess` among the selected options (for ceilings). */
export function requiredAccessForSelection(
  groups: ReadonlyArray<ServerProviderModeGroup>,
  selection: ProviderModeSelection,
): RuntimeMode {
  if (validateProviderModeSelection(groups, selection).length) return "full-access";
  let required: RuntimeMode = "approval-required";
  for (const group of groups) {
    const entry = selection[group.id];
    const selected = findModeOption(group, entry?.option) ?? defaultModeOption(group);
    if (selected) required = higherRuntimeMode(required, selected.requiresAccess);
    const base = findModeOption(group, entry?.base);
    if (base) required = higherRuntimeMode(required, base.requiresAccess);
  }
  return required;
}

export const selectionWithinCeiling = (
  groups: ReadonlyArray<ServerProviderModeGroup>,
  selection: ProviderModeSelection,
  ceiling: RuntimeMode,
): boolean =>
  RUNTIME_MODE_RANK[requiredAccessForSelection(groups, selection)] <= RUNTIME_MODE_RANK[ceiling];

/**
 * Translates the legacy enums into a selection using each group's published
 * `legacySelection`. Returns `undefined` when any group does not run that combination.
 */
export function selectionFromLegacy(
  groups: ReadonlyArray<ServerProviderModeGroup>,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
): ProviderModeSelection | undefined {
  const selection: Record<string, { option: string; base?: string }> = {};
  for (const group of groups) {
    const optionId = group.legacySelection[legacyModeKey(runtimeMode, interactionMode)];
    if (optionId === undefined) return undefined;
    const option = findModeOption(group, optionId);
    if (!option || option.available === false) return undefined;
    const baseId = group.legacySelection[legacyModeKey(runtimeMode, "default")];
    selection[group.id] =
      option.interaction === "plan" &&
      group.carriesAccess &&
      baseId !== undefined &&
      findModeOption(group, baseId)?.available !== false
        ? { option: optionId, base: baseId }
        : { option: optionId };
  }
  return selection;
}

export type ProviderModeSelectionIssue =
  | { readonly kind: "unknown-group"; readonly groupId: string }
  | { readonly kind: "unknown-option"; readonly groupId: string; readonly optionId: string }
  | {
      readonly kind: "unavailable-option";
      readonly groupId: string;
      readonly optionId: string;
      readonly reason?: string;
    };

export function validateProviderModeSelection(
  groups: ReadonlyArray<ServerProviderModeGroup>,
  selection: ProviderModeSelection,
): ReadonlyArray<ProviderModeSelectionIssue> {
  const issues: Array<ProviderModeSelectionIssue> = [];
  for (const [groupId, entry] of Object.entries(selection)) {
    const group = groups.find((candidate) => candidate.id === groupId);
    if (!group) {
      issues.push({ kind: "unknown-group", groupId });
      continue;
    }
    for (const optionId of entry.base === undefined ? [entry.option] : [entry.option, entry.base]) {
      const option = findModeOption(group, optionId);
      if (!option) issues.push({ kind: "unknown-option", groupId, optionId });
      else if (option.available === false) {
        issues.push({
          kind: "unavailable-option",
          groupId,
          optionId,
          ...(option.unavailableReason ? { reason: option.unavailableReason } : {}),
        });
      }
    }
  }
  return issues;
}

/** Whether the provider lists an option that grants exactly this level. */
export const providerListsRuntimeMode = (
  groups: ReadonlyArray<ServerProviderModeGroup>,
  runtimeMode: RuntimeMode,
): boolean =>
  groups.some(
    (group) =>
      group.carriesAccess &&
      group.options.some(
        (option) => option.grantsAccess === runtimeMode && option.available !== false,
      ),
  );

export interface EffectiveDefaultSelection {
  readonly selection: ProviderModeSelection;
  /** False when the provider cannot run the bigbud-wide default and fell back. */
  readonly matchesDefault: boolean;
  /** True when a saved per-provider override was ignored because it is no longer valid. */
  readonly overrideIgnored: boolean;
}

/**
 * A provider's starting selection for a new thread: its valid saved override, else
 * the native default for oh-my-pi, otherwise the bigbud-wide default, else the closest
 * level that is not more permissive, else the provider's lowest level.
 */
export function effectiveDefaultSelection(input: {
  readonly groups: ReadonlyArray<ServerProviderModeGroup>;
  readonly provider?: ProviderKind | null | undefined;
  readonly defaultAccess: RuntimeMode;
  readonly override?: ProviderModeSelection | undefined;
}): EffectiveDefaultSelection | undefined {
  const { groups, defaultAccess, override } = input;
  let overrideIgnored = false;
  if (override !== undefined) {
    const known = groups.every((group) => override[group.id] !== undefined);
    if (known && validateProviderModeSelection(groups, override).length === 0) {
      return { selection: override, matchesDefault: true, overrideIgnored: false };
    }
    overrideIgnored = true;
  }
  // Native startup must not turn a legacy full-access ceiling into explicit yolo.
  if (input.provider === "ohMyPi") {
    const selection: Record<string, { option: string }> = {};
    for (const group of groups) {
      const option = group.options.find((item) => item.isDefault && item.available !== false);
      if (!option) return undefined;
      selection[group.id] = { option: option.id };
    }
    return { selection, matchesDefault: true, overrideIgnored };
  }
  const exact = selectionFromLegacy(groups, defaultAccess, "default");
  if (exact && deriveProviderModes(groups, exact).runtimeMode === defaultAccess) {
    return { selection: exact, matchesDefault: true, overrideIgnored };
  }
  const lower = RUNTIME_MODES_ASCENDING.filter(
    (mode) => RUNTIME_MODE_RANK[mode] < RUNTIME_MODE_RANK[defaultAccess],
  ).toReversed();
  const higher = RUNTIME_MODES_ASCENDING.filter(
    (mode) => RUNTIME_MODE_RANK[mode] > RUNTIME_MODE_RANK[defaultAccess],
  );
  for (const mode of [...lower, ...higher]) {
    const candidate = selectionFromLegacy(groups, mode, "default");
    if (candidate && deriveProviderModes(groups, candidate).runtimeMode === mode) {
      return { selection: candidate, matchesDefault: false, overrideIgnored };
    }
  }
  return exact ? { selection: exact, matchesDefault: false, overrideIgnored } : undefined;
}

/** Settings store per-provider overrides as arrays so a patch replaces them whole. */
export interface ProviderModeDefaultEntryLike {
  readonly group: string;
  readonly option: string;
  readonly base?: string | undefined;
}

export function selectionFromDefaultEntries(
  entries: ReadonlyArray<ProviderModeDefaultEntryLike> | null | undefined,
): ProviderModeSelection | undefined {
  if (!entries || entries.length === 0) return undefined;
  const selection: Record<string, { option: string; base?: string }> = {};
  for (const entry of entries) {
    selection[entry.group] =
      entry.base === undefined
        ? { option: entry.option }
        : { option: entry.option, base: entry.base };
  }
  return selection;
}

export function defaultEntriesFromSelection(
  selection: ProviderModeSelection,
): ReadonlyArray<ProviderModeDefaultEntryLike> {
  return Object.entries(selection).map(([group, entry]) =>
    entry.base === undefined
      ? { group, option: entry.option }
      : { group, option: entry.option, base: entry.base },
  );
}

/**
 * Do not turn missing mode discovery into an explicit yolo override: native startup
 * needs both the ceiling and the selection. Fail closed if the server rejects it.
 */
export function providerDefaultModes(input: {
  readonly groups: ReadonlyArray<ServerProviderModeGroup> | undefined;
  readonly provider?: ProviderKind | null | undefined;
  readonly defaultAccess: RuntimeMode;
  readonly overrideEntries?: ReadonlyArray<ProviderModeDefaultEntryLike> | null | undefined;
}): DerivedProviderModes & { readonly selection?: ProviderModeSelection } {
  const { defaultAccess } = input;
  if (input.provider === "ohMyPi" && !input.groups?.length) {
    return {
      runtimeMode: "full-access",
      interactionMode: "default",
      selection: { mode: { option: "chat" }, permissions: { option: "native" } },
    };
  }
  if (!input.groups || input.groups.length === 0) {
    return { runtimeMode: defaultAccess, interactionMode: "default" };
  }
  const resolved = effectiveDefaultSelection({
    groups: input.groups,
    provider: input.provider,
    defaultAccess,
    override: selectionFromDefaultEntries(input.overrideEntries),
  });
  if (!resolved) return { runtimeMode: defaultAccess, interactionMode: "default" };
  return {
    ...deriveProviderModes(input.groups, resolved.selection),
    selection: resolved.selection,
  };
}

/** Resolve new-thread fields without leaking provider-specific choices across providers. */
export function newThreadProviderModes(
  provider: ProviderKind | null | undefined,
  config: {
    readonly providers: readonly ServerProvider[];
    readonly settings: Pick<ServerSettings, "defaultAgentAccess" | "providerModeDefaults">;
  },
): DerivedProviderModes & { readonly providerModeSelection?: ProviderModeSelection } {
  const { selection, ...modes } = providerDefaultModes({
    provider,
    groups: config.providers.find((entry) => entry.provider === provider)?.modeGroups,
    defaultAccess: config.settings.defaultAgentAccess,
    overrideEntries: provider ? config.settings.providerModeDefaults[provider] : undefined,
  });
  return selection ? { ...modes, providerModeSelection: selection } : modes;
}

export interface ProviderModeSelectionState {
  readonly pendingSelection?: ProviderModeSelection | null | undefined;
  readonly providerModeSelection?: ProviderModeSelection | null | undefined;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

/**
 * `{ providerModeSelection: null }` when a legacy Access or Mode change actually changes a
 * value, so a stored selection never disagrees with the legacy values. Shared by the
 * server projectors and the web and mobile event reducers.
 */
export function legacyModeSelectionResetFor(
  current: ProviderModeSelectionState | undefined,
  change: {
    readonly runtimeMode?: RuntimeMode;
    readonly interactionMode?: ProviderInteractionMode;
  },
): { readonly providerModeSelection?: null; readonly pendingSelection?: null } {
  if (!current?.providerModeSelection && !current?.pendingSelection) return {};
  const runtimeChanged =
    change.runtimeMode !== undefined && change.runtimeMode !== current.runtimeMode;
  const interactionChanged =
    change.interactionMode !== undefined && change.interactionMode !== current.interactionMode;
  return runtimeChanged || interactionChanged
    ? {
        providerModeSelection: null,
        ...(current.pendingSelection ? { pendingSelection: null } : {}),
      }
    : {};
}

/** Structural equality of two selections; null and undefined equal an empty selection. */
export function providerModeSelectionsEqual(
  left: ProviderModeSelection | null | undefined,
  right: ProviderModeSelection | null | undefined,
): boolean {
  const leftKeys = Object.keys(left ?? {});
  if (leftKeys.length !== Object.keys(right ?? {}).length) return false;
  return leftKeys.every((groupId) => {
    const a = left?.[groupId];
    const b = right?.[groupId];
    return a !== undefined && b !== undefined && a.option === b.option && a.base === b.base;
  });
}

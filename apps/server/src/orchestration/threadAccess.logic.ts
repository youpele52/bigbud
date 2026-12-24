/**
 * Pure access mapping between a parent thread and its children (child-access-follows-parent
 * plan). Only access follows the parent: a child's own Chat/Plan state is always kept.
 *
 * Used by thread creation (`create_thread`), the live sync reactor and the one-time reconcile,
 * so a child gets the same access whichever path set it.
 *
 * @module threadAccess.logic
 */
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  type OrchestrationThread,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@bigbud/contracts";
import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";
import { mergeLegacyProviderModes } from "@bigbud/shared/providerModes.legacy";
import {
  defaultModeOption,
  deriveProviderModes,
  providerModeSelectionsEqual,
  selectionFromLegacy,
  validateProviderModeSelection,
} from "@bigbud/shared/providerModes";
import {
  accessOptionId,
  accessSelectionChanged,
  withAccessEntriesOf,
} from "@bigbud/shared/threadAccess";

type Groups = ReadonlyArray<ServerProviderModeGroup>;
type Entry = ProviderModeSelection[string];

/** The access-relevant state of a thread. */
export interface ThreadAccessState {
  readonly provider: string;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly providerModeSelection?: ProviderModeSelection | null | undefined;
}

/** A child's access: the legacy level, plus a selection when its provider publishes groups. */
export interface ChildAccess {
  readonly runtimeMode: RuntimeMode;
  /** Null when the provider publishes no groups: only the legacy level applies. */
  readonly selection: ProviderModeSelection | null;
}

/**
 * A thread's confirmed access state. A pending selection is a request, not access, so it
 * never counts: while one is pending the stored selection and level are still the confirmed
 * ones (`projectThreadProviderModesSet`).
 */
export const threadAccessState = (thread: OrchestrationThread): ThreadAccessState => ({
  provider: thread.session?.providerName ?? thread.modelSelection.provider,
  runtimeMode: thread.runtimeMode,
  interactionMode: thread.interactionMode,
  providerModeSelection: thread.providerModeSelection,
});

/** The stored selection while it is valid for `groups`, else the one the legacy values map to. */
export function effectiveSelection(
  groups: Groups,
  thread: Omit<ThreadAccessState, "provider">,
): ProviderModeSelection | undefined {
  const stored = thread.providerModeSelection;
  if (stored && validateProviderModeSelection(groups, stored).length === 0) return stored;
  return selectionFromLegacy(groups, thread.runtimeMode, thread.interactionMode);
}

/**
 * The access a child gets from its parent.
 *
 * - Same provider: the parent's options for groups that carry access.
 * - Different provider: the equivalent level from the legacy mapping, at the child's own
 *   Chat/Plan mode, keeping the child's other entries.
 * - Without groups: the legacy level only.
 *
 * Returns `undefined` when the child's provider cannot express the parent's level.
 */
export function childAccessSelection(
  parent: ThreadAccessState,
  child: ThreadAccessState,
  childGroups: Groups | undefined,
): ChildAccess | undefined {
  if (!childGroups || childGroups.length === 0) {
    return { runtimeMode: parent.runtimeMode, selection: null };
  }
  const childSelection = effectiveSelection(childGroups, child);
  const parentSelection =
    parent.provider === child.provider ? effectiveSelection(childGroups, parent) : undefined;
  const selection =
    parentSelection && childSelection
      ? withAccessEntriesOf(childGroups, childSelection, parentSelection, parent.runtimeMode)
      : mergeLegacyProviderModes(
          childGroups,
          { ...child, providerModeSelection: childSelection ?? null },
          { runtimeMode: parent.runtimeMode, interactionMode: child.interactionMode },
        );
  if (!selection || validateProviderModeSelection(childGroups, selection).length > 0) {
    return undefined;
  }
  return { runtimeMode: deriveProviderModes(childGroups, selection).runtimeMode, selection };
}

/**
 * A cheap key of a thread's confirmed access: its level plus the access option of every
 * access-carrying group. Equal keys mean a mode change left the access alone (a Plan toggle).
 */
export function threadAccessKey(groups: Groups, thread: ThreadAccessState): string {
  const selection = effectiveSelection(groups, thread);
  return JSON.stringify([
    thread.runtimeMode,
    ...groups
      .filter((group) => group.carriesAccess)
      .map((group) => accessOptionId(group, selection?.[group.id], thread.runtimeMode) ?? null),
  ]);
}

/**
 * Whether a requested mode change alters a thread's access: its level, or the option of an
 * access-carrying group. A plan entry stored without a base counts at the level each side
 * runs at, so a Chat/Plan toggle never reads as an access change.
 */
export function accessRequestChanges(
  groups: Groups,
  thread: Omit<ThreadAccessState, "provider">,
  request: { readonly runtimeMode: RuntimeMode; readonly selection?: ProviderModeSelection },
): boolean {
  if (request.runtimeMode !== thread.runtimeMode) return true;
  if (!request.selection) return false;
  const current = effectiveSelection(groups, thread);
  return (
    current !== undefined &&
    accessSelectionChanged(groups, current, request.selection, {
      before: thread.runtimeMode,
      after: deriveProviderModes(groups, request.selection).runtimeMode,
    })
  );
}

/** Whether applying `next` would change the child's access at all. */
export function childAccessDiffers(
  groups: Groups | undefined,
  child: ThreadAccessState,
  next: ChildAccess,
): boolean {
  if (next.runtimeMode !== child.runtimeMode) return true;
  if (next.selection === null || !groups || groups.length === 0) return false;
  const current = effectiveSelection(groups, child);
  return !current || !providerModeSelectionsEqual(current, next.selection);
}

/**
 * The modes a new child starts with: the provider's default Chat/Plan mode (non-access groups
 * at their default option) and the parent's access. Falls back to the parent's level with the
 * default interaction mode when the provider cannot express it.
 */
export function newChildThreadModes(input: {
  readonly parent: ThreadAccessState;
  readonly childProvider: string;
  readonly groups: Groups | undefined;
}): {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly providerModeSelection?: ProviderModeSelection;
} {
  const fallback = {
    runtimeMode: input.parent.runtimeMode,
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
  } as const;
  const groups = input.groups;
  if (!groups || groups.length === 0) return fallback;
  const defaults: Record<string, Entry> = {};
  for (const group of groups) {
    const option = defaultModeOption(group);
    if (option) defaults[group.id] = { option: option.id };
  }
  const derived = deriveProviderModes(groups, defaults);
  const access = childAccessSelection(
    input.parent,
    { provider: input.childProvider, ...derived, providerModeSelection: defaults },
    groups,
  );
  if (!access?.selection) return fallback;
  return {
    ...deriveProviderModes(groups, access.selection),
    providerModeSelection: access.selection,
  };
}

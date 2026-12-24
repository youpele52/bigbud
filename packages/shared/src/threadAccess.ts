/**
 * Child-thread access following, shared by the server and the web and mobile clients
 * (child-access-follows-parent plan). Only access follows a parent: every helper here keeps
 * a thread's own Chat/Plan state and only compares or copies access-carrying entries.
 *
 * @module threadAccess
 */
import type { ThreadAccessSource } from "@bigbud/contracts/orchestration/orchestration.access.ts";
import type { RuntimeMode } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";

import { defaultModeOption, findModeOption, legacyModeKey } from "./providerModes";

type Groups = ReadonlyArray<ServerProviderModeGroup>;
type Entry = ProviderModeSelection[string];

/**
 * The follow flag an access event sets: `user` unlinks a child from its parent's access,
 * `parent` re-links it. Older events carry no source and leave the flag unchanged.
 */
export function accessFollowsParentFor(accessSource: ThreadAccessSource | undefined): {
  readonly accessFollowsParent?: boolean;
} {
  return accessSource === undefined ? {} : { accessFollowsParent: accessSource === "parent" };
}

/** A thread that exists and is neither deleted nor being deleted. */
export function isLiveThread<
  T extends { readonly deletedAt: string | null; readonly deletingAt?: string | null | undefined },
>(thread: T | undefined): thread is T {
  return thread !== undefined && thread.deletedAt === null && (thread.deletingAt ?? null) === null;
}

/**
 * The option whose access counts for an entry: a plan option's `base`, else the option.
 * A plan option stored without a base counts as the level's own non-plan option when
 * `fallbackLevel` is known and the group publishes one.
 */
export function accessOptionId(
  group: ServerProviderModeGroup,
  entry: Entry | undefined,
  fallbackLevel?: RuntimeMode,
): string | undefined {
  if (entry === undefined) return defaultModeOption(group)?.id;
  if (findModeOption(group, entry.option)?.interaction !== "plan") return entry.option;
  if (entry.base !== undefined) return entry.base;
  return fallbackLevel === undefined
    ? entry.option
    : (group.legacySelection[legacyModeKey(fallbackLevel, "default")] ?? entry.option);
}

/** Whether two selections differ in an access-carrying group (plan overlays ignored). */
export function accessSelectionChanged(
  groups: Groups,
  before: ProviderModeSelection,
  after: ProviderModeSelection,
  levels: { readonly before?: RuntimeMode; readonly after?: RuntimeMode } = {},
): boolean {
  return groups.some(
    (group) =>
      group.carriesAccess &&
      accessOptionId(group, before[group.id], levels.before) !==
        accessOptionId(group, after[group.id], levels.after),
  );
}

/**
 * `target` with the access-carrying entries of `source`: a plan option in `target` keeps
 * its option and takes the source's access as its `base`; every other entry of `target`
 * (its Chat/Plan state and non-access groups) is kept.
 */
export function withAccessEntriesOf(
  groups: Groups,
  target: ProviderModeSelection,
  source: ProviderModeSelection,
  sourceLevel?: RuntimeMode,
): ProviderModeSelection {
  const next: Record<string, Entry> = { ...target };
  for (const group of groups) {
    if (!group.carriesAccess) continue;
    const sourceEntry = source[group.id];
    if (sourceEntry === undefined) continue;
    const access = accessOptionId(group, sourceEntry, sourceLevel);
    if (access === undefined) continue;
    const targetEntry = target[group.id];
    next[group.id] =
      targetEntry !== undefined && findModeOption(group, targetEntry.option)?.interaction === "plan"
        ? { option: targetEntry.option, base: access }
        : { option: access };
  }
  return next;
}

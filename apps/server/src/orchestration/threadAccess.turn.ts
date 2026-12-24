/**
 * Turn starts and queue releases on a child that follows its parent's access
 * (child-access-follows-parent plan).
 *
 * Modes carried by a turn start, a queued prompt or a "Send now" release are not an explicit
 * Access change: they never stamp `accessSource`, so they must not move a following child's
 * access either, or the child would silently diverge while it still shows "Follows parent".
 * A client may also hold a stale level (a draft or a prompt queued before the parent changed).
 * The server therefore applies the child's own followed access, whatever the client sent:
 *
 * - Release settings, which persist on the thread, keep the thread's access; only their
 *   Chat/Plan and non-access entries apply.
 * - A turn runs at the thread's access, and never above its live parent's level while a
 *   lowering sync still waits for the busy child. A lower level the turn asked for is kept
 *   for that turn: following never makes a turn more permissive than requested.
 * - The engine hydrates the parent before these commands (`prepareCommandState`). If it still
 *   cannot load it, the turn runs at the child's own access at most (fail closed).
 *
 * An explicit Access change still goes through `thread.runtime-mode.set` /
 * `thread.provider-modes.set`, which stamps `user` and unlinks the child.
 *
 * @module threadAccess.turn
 */
import type {
  OrchestrationReadModel,
  OrchestrationThread,
  ProviderInteractionMode,
  RuntimeMode,
} from "@bigbud/contracts";
import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";
import { RUNTIME_MODE_RANK } from "@bigbud/shared/providerModes";
import { isLiveThread, withAccessEntriesOf } from "@bigbud/shared/threadAccess";

import { seedAccessGroups } from "./threadAccess.groups.ts";
import {
  childAccessSelection,
  effectiveSelection,
  threadAccessState,
} from "./threadAccess.logic.ts";

export interface TurnAccessModes {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode?: ProviderInteractionMode | undefined;
  readonly providerModeSelection?: ProviderModeSelection | undefined;
}

/**
 * Whether the thread follows its parent's access, and that parent when it is loaded.
 * `undefined` means it does not follow: it has no parent, the user unlinked it, or the parent
 * is deleted or being deleted. A following child whose parent is not in the read model (the
 * engine could not hydrate it) still follows: the clamp then fails closed to the child's own
 * stored access, never to the level a client sent.
 */
export function followedParentOf(
  readModel: OrchestrationReadModel,
  thread: OrchestrationThread,
): { readonly parent: OrchestrationThread | undefined } | undefined {
  const parentId = thread.parentThread?.threadId;
  if (parentId === undefined || thread.accessFollowsParent === false) return undefined;
  const parent = readModel.threads.find((candidate) => candidate.id === parentId);
  if (parent === undefined) return { parent: undefined };
  return isLiveThread(parent) ? { parent } : undefined;
}

const groupsOf = (thread: OrchestrationThread) =>
  seedAccessGroups(threadAccessState(thread).provider);

/** `requested` at the thread's confirmed access; its Chat/Plan and other entries are kept. */
function atThreadAccess(
  groups: ReadonlyArray<ServerProviderModeGroup>,
  thread: OrchestrationThread,
  requested: TurnAccessModes,
): TurnAccessModes {
  const current = requested.providerModeSelection && effectiveSelection(groups, thread);
  return {
    runtimeMode: thread.runtimeMode,
    ...(requested.providerModeSelection
      ? {
          providerModeSelection: current
            ? withAccessEntriesOf(
                groups,
                requested.providerModeSelection,
                current,
                thread.runtimeMode,
              )
            : requested.providerModeSelection,
        }
      : {}),
  };
}

/** Release settings for a following child keep its access; others pass through unchanged. */
export function followedReleaseModes<T extends TurnAccessModes>(
  readModel: OrchestrationReadModel,
  thread: OrchestrationThread,
  settings: T,
): T {
  if (!followedParentOf(readModel, thread)) return settings;
  return { ...settings, ...atThreadAccess(groupsOf(thread), thread, settings) };
}

/** The access a turn on this thread runs at (see the module notes). */
export function followedTurnModes<T extends TurnAccessModes>(
  readModel: OrchestrationReadModel,
  thread: OrchestrationThread,
  requested: T,
): T {
  const following = followedParentOf(readModel, thread);
  if (!following) return requested;
  const { parent } = following;
  const groups = groupsOf(thread);
  let followed = atThreadAccess(groups, thread, requested);
  if (parent && RUNTIME_MODE_RANK[parent.runtimeMode] < RUNTIME_MODE_RANK[thread.runtimeMode]) {
    // The parent lowered its access while this child was busy; the sync is still pending.
    const lowered = childAccessSelection(
      threadAccessState(parent),
      {
        ...threadAccessState(thread),
        interactionMode: requested.interactionMode ?? thread.interactionMode,
        providerModeSelection: followed.providerModeSelection ?? thread.providerModeSelection,
      },
      groups,
    );
    if (lowered) {
      followed = {
        runtimeMode: lowered.runtimeMode,
        ...(requested.providerModeSelection && lowered.selection
          ? { providerModeSelection: lowered.selection }
          : {}),
      };
    }
  }
  if (RUNTIME_MODE_RANK[requested.runtimeMode] < RUNTIME_MODE_RANK[followed.runtimeMode]) {
    return requested;
  }
  const { providerModeSelection: _requestedSelection, ...rest } = requested;
  return { ...rest, ...followed } as T;
}
